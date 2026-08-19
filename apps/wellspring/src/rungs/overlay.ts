/**
 * The **overlay** rung.
 *
 * Overlay truth has three sources and they disagree:
 *
 * ```
 *   route table          →  what the tunnel CLAIMS to carry
 *                           always available; states intent, not behavior
 *   egress identity      →  where traffic ACTUALLY exits
 *                           ambiguous when tunneling to your own premises
 *   handshake + counters →  whether bytes actually MOVE
 *                           unambiguous — and absent for GUI-managed tunnels
 * ```
 *
 * This rung reports all three and names the disagreement rather than picking a
 * winner. Collapsing them into one green check would be a lie, and it is the
 * specific lie that lets a tunnel with a four-hour-old handshake present as
 * fully healthy while passing nothing.
 */

import type { CommandRunner, Deadline } from '../exec';
import { type Finding, finding, findingKey } from '../findings';
import {
  type NetworkConnection,
  type WgInterface,
  type WgPeer,
  isTunnelInterface,
  physicalDefaultRoute,
  tunnelDefaultRoutes,
} from '../parsers';
import { PROBE_TIMEOUT_MS, httpFetch } from '../probes';
import type { SystemState } from '../state';

const RUNG = 'overlay';

/**
 * A handshake older than this means the tunnel is not carrying traffic.
 *
 * WireGuard rekeys roughly every two minutes while data flows, and a peer with
 * persistent-keepalive handshakes regardless. Five minutes is comfortably past
 * both without flagging a tunnel that is merely idle between rekeys.
 *
 * ponytail: one fixed threshold, not a per-peer derivation from the peer's own
 * keepalive interval. Derive it per peer if a tunnel with an unusual keepalive
 * starts producing false alarms.
 */
export const STALE_HANDSHAKE_SEC = 300;

/**
 * Where the egress-identity probe asks "what address does the world see?".
 * Overridable because it is the one thing in this rung that leaves the machine.
 */
export const DEFAULT_EGRESS_URL = 'https://api.ipify.org';

export interface OverlayDeps {
  run: CommandRunner;
  deadline: Deadline;
  egressUrl?: string;
  staleHandshakeSec?: number;
}

/**
 * The name to report a tunnel by, and to key its findings on.
 *
 * `wg show` reports the REAL interface (`utun5`), because that is the device
 * the socket belongs to. `wg-quick` records the logical name alongside it in
 * `/var/run/wireguard/<name>.name`. Reporting the real interface would be worse
 * than ugly: utun numbering shifts with the order tunnels came up, so the same
 * tunnel would produce a different finding key on the next run, and the key
 * grammar requires stability across runs.
 */
function tunnelName(state: SystemState, iface: WgInterface): string {
  return state.wgNames.get(iface.name) ?? iface.name;
}

/**
 * Tunnels come from two sources that only partly overlap, and the rung has to
 * walk BOTH:
 *
 * - `scutil --nc list` sees Network-Extension tunnels (the GUI app's) and knows
 *   their connection state, but has no handshake or counters for them.
 * - `wg show` sees `wg-quick`-managed tunnels, with handshake and counters —
 *   and those do not appear in `scutil --nc list` at all, because they are
 *   plain `utun` devices, not network services.
 *
 * Driving this loop from `scutil` alone means the handshake check silently
 * stops running the moment a tunnel is migrated to `wg-quick` — the tool would
 * report nothing about the very signal the migration was performed to obtain.
 * That is the "healthy because it never looked" failure this rung exists to
 * prevent, so the union is not a nicety.
 */
export function overlayFindings(state: SystemState): Finding[] {
  const findings: Finding[] = [overlayStatusFinding(state), ...routeClaimFindings(state)];
  const storm = dnsStormFinding(state);
  if (storm) findings.push(storm);
  const connected = state.connections.filter((c) => c.state === 'Connected');
  const inspected = new Set<string>();

  for (const connection of connected) {
    // Matched by name ONLY. There used to be a positional fallback here
    // (`?? state.wg[0]`); with one GUI tunnel and one wg-quick tunnel up, it
    // attributed the wg-quick tunnel's healthy handshake to the GUI tunnel it
    // knows nothing about — inventing health out of a different tunnel's data.
    const iface = state.wg.find((i) => tunnelName(state, i) === connection.name);
    if (!iface) {
      findings.push(blindSpotFinding(state, connection));
      continue;
    }
    inspected.add(iface.name);
    findings.push(...interfaceFindings(state, iface));
  }

  for (const iface of state.wg) {
    if (inspected.has(iface.name)) continue;
    inspected.add(tunnelName(state, iface));
    findings.push(...interfaceFindings(state, iface));
  }

  // Nothing is up, but configs exist: offer each as something that CAN be
  // started. One finding per config rather than one with a list, so each gets
  // its own stable key and its own action — the finding model already does
  // per-target, and a single finding cannot carry a choice.
  if (state.wgQuickTunnels.length === 0 && connected.length === 0) {
    for (const name of state.wgConfigured) {
      findings.push(
        finding({
          rung: RUNG,
          key: findingKey(RUNG, name, 'available'),
          severity: 'info',
          title: `"${name}" is configured but not running`,
          detail:
            'A wg-quick config exists for it. Starting it needs privilege, which is what the helper is for.',
        }),
      );
    }
  }

  // A running wg-quick tunnel gets its own per-tunnel finding, mirroring the
  // `available` one, so stopping it has a stable key and an action. The
  // per-peer handshake findings are health EVIDENCE; this is the handle.
  // GUI-managed tunnels are deliberately absent: they toggle via
  // `scutil --nc` with no privilege, so they never touch the helper.
  for (const name of state.wgQuickTunnels) {
    findings.push(
      finding({
        rung: RUNG,
        key: findingKey(RUNG, name, 'running'),
        severity: 'info',
        title: `"${name}" is running`,
        detail:
          'A wg-quick tunnel. Stopping it needs privilege, which is what the helper is for — and while it is up it re-applies its own resolver to every network service every ~2s.',
      }),
    );
  }

  // A wg-quick tunnel wellspring can see is up but cannot read. Its socket in
  // /var/run/wireguard is root:daemon 0600, so an unprivileged run gets nothing
  // from `wg show` — for a tunnel it manages itself. Reporting silence here
  // would mean the migration to wg-quick appeared to deliver the handshake
  // signal while delivering nothing.
  for (const name of state.wgQuickTunnels) {
    if (inspected.has(name)) continue;
    findings.push(unreadableTunnelFinding(state, name));
  }
  return findings;
}

/**
 * Is a VPN up, and which profile? ALWAYS emitted.
 *
 * Previously the rung said nothing at all when no tunnel was up, which for an
 * operator who expects one is the least useful possible answer: silence reads
 * as "fine". It also matters in the other direction — a `wg-quick` tunnel
 * rewrites the resolver on every network service and re-applies it every two
 * seconds, so "why does my DNS keep changing back?" has exactly one cause and
 * the tool should name it without being asked.
 *
 * Both sources are readable unprivileged: `wg-quick` tunnels from the run
 * directory's filenames, GUI tunnels from `scutil --nc list`.
 */
export function overlayStatusFinding(state: SystemState): Finding {
  const cliTunnels = state.wgQuickTunnels;
  const guiTunnels = state.connections
    .filter((c) => c.state === 'Connected')
    .map((c) => c.name)
    .filter((name) => !cliTunnels.includes(name));
  const all = [...cliTunnels, ...guiTunnels];
  const key = findingKey(RUNG, 'tunnels', 'up');

  if (all.length === 0) {
    const available =
      state.wgConfigured.length > 0
        ? ` Configured and available to start: ${state.wgConfigured.join(', ')}.`
        : ' No wg-quick configs are present either.';
    return finding({
      rung: RUNG,
      key,
      severity: 'info',
      title: 'No VPN tunnel is up',
      detail: `Neither wg-quick nor the system VPN list reports a connected tunnel. Anything that resolves or routes only over a tunnel is unreachable right now — and this is stated rather than left as silence, because an expected-but-absent tunnel is exactly what silence hides.${available}`,
    });
  }

  const described = [
    ...cliTunnels.map((n) => `${n} (wg-quick)`),
    ...guiTunnels.map((n) => `${n} (GUI-managed)`),
  ].join(', ');

  // Which resolver the tunnel is imposing, if any — the answer to "why does my
  // DNS keep changing back?".
  const imposed = [
    ...new Set(
      state.services
        .filter((svc) => svc.device !== '')
        .flatMap((svc) => state.configuredDns.get(svc.name) ?? []),
    ),
  ];
  const dnsNote =
    cliTunnels.length > 0 && imposed.length > 0
      ? ` While a wg-quick tunnel with a DNS line is up it re-applies its resolver (${imposed.join(', ')}) to EVERY network service every ~2s, so a hand-set resolver will not stick — bring the tunnel down first.`
      : '';

  return finding({
    rung: RUNG,
    key,
    severity: 'info',
    title: `VPN is UP: ${described}`,
    detail: `${all.length} tunnel(s) connected.${dnsNote}`,
  });
}

/**
 * The `wg-quick` DNS re-application storm.
 *
 * On macOS, a `wg-quick` tunnel whose config carries a `DNS =` line backgrounds
 * a monitor daemon that calls `set_dns` on every route event AND re-arms itself
 * on a two-second timer (`sleep 2 && kill -ALRM`) for as long as the tunnel is
 * up. `set_dns` walks EVERY network service and runs four `networksetup`
 * invocations against each: two to read the current value, two to write the
 * tunnel's. Nothing converges it; the timer just keeps going.
 *
 * Measured on this machine 2026-08-19: 114 `networksetup` processes in 10
 * seconds against 5 services, sustained for 5h31m, which pinned `airportd` at
 * 66.7% CPU, `configd` at 11.3% and `opendirectoryd` at 5.3%. Wi-Fi is one of
 * the services it rewrites, which is why the Wi-Fi daemon is implicated in what
 * looks like a DNS problem. Suspending the monitor took all three to ~0.
 *
 * DETECTED FROM STATE ALREADY READ, deliberately. The direct signal is a
 * `networksetup` process descended from the `wg-quick` monitor, but those live
 * tens of milliseconds, so catching one reliably means sampling `ps` repeatedly
 * and the quick tier's whole budget is ~0.2s. The structural signature costs
 * nothing: `set_dns` writes the SAME resolver to EVERY service, including ones
 * with no relation to the tunnel, and no other mechanism does that.
 *
 * ponytail: inferred from uniformity, not observed directly. If a false
 * positive ever shows up (an operator who really did set one resolver on every
 * service by hand), confirm it with a `ps` for a `networksetup` descendant of
 * the monitor — but only once this has already fired, so the cost stays off the
 * common path.
 */
export function dnsStormFinding(state: SystemState): Finding | null {
  if (state.wgQuickTunnels.length === 0) return null;

  // Services with no device are not real interfaces and `set_dns` skips them.
  const services = state.services.filter((svc) => svc.device !== '');
  // With one service, "every service agrees" is vacuous and proves nothing.
  if (services.length < 2) return null;

  const resolvers = services.map((svc) => (state.configuredDns.get(svc.name) ?? []).join(', '));
  const imposed = resolvers[0];
  if (imposed === undefined || imposed === '') return null;
  if (!resolvers.every((r) => r === imposed)) return null;

  // Four `networksetup` execs per service per pass: -getdnsservers,
  // -getsearchdomains, -setdnsservers, -setsearchdomains.
  const perPass = services.length * 4;
  const perMinute = perPass * 30;
  const tunnels = state.wgQuickTunnels;
  const blame =
    tunnels.length === 1 ? `"${tunnels[0]}"` : `one of ${tunnels.map((t) => `"${t}"`).join(', ')}`;

  return finding({
    rung: RUNG,
    key: findingKey(RUNG, 'dns', 'storm'),
    severity: 'warn',
    title: `${blame} is re-applying DNS to every network service, ~30x a minute`,
    detail: `All ${services.length} network services carry the identical resolver ${imposed}, which is the signature of wg-quick's DNS monitor rather than of configuration. While the tunnel is up it re-runs that write every ~2 seconds forever: about ${perPass} networksetup processes per pass, ~${perMinute} per minute, each one a SystemConfiguration write. That is what keeps airportd, configd and opendirectoryd busy, and it is why a hand-set resolver will not stick. Wi-Fi is one of the services it rewrites, so the Wi-Fi daemon looks implicated in what presents as a DNS problem.`,
    remediation: `The durable fix is to drop the DNS line from the tunnel's config and put the split-horizon names in /etc/resolver instead (one file per domain, e.g. /etc/resolver/example.net containing "nameserver ${imposed.split(',')[0]}"). That resolves those names over the tunnel with no monitor, no networksetup and no ongoing CPU, and it cannot take the rest of DNS down with it. To stop the storm right now without dropping the tunnel or losing its routes: suspend the monitor with "sudo kill -STOP <pid of wg-quick up ${tunnels[0]}>", reversible with -CONT. Do not use kill -9: the monitor holds the only copy of your pre-tunnel resolvers and its exit trap is what restores them.`,
  });
}

/** What the route table says the overlay has claimed. Always available. */
function routeClaimFindings(state: SystemState): Finding[] {
  const tunnelDefaults = tunnelDefaultRoutes(state.routes);
  const tunnelRoutes = state.routes.filter((r) => isTunnelInterface(r.netif));
  if (tunnelRoutes.length === 0) return [];

  // Keyed and reported by the LOGICAL name wherever it is known, for the same
  // reason `tunnelName` exists: `utun` numbering shifts with the order tunnels
  // came up, so this finding's key changed across reboots for an unchanged
  // machine. It kept doing so after the name mapping started working, because
  // this one route reads the device straight out of the route table.
  const interfaces = [...new Set(tunnelRoutes.map((r) => state.wgNames.get(r.netif) ?? r.netif))];
  const claim =
    tunnelDefaults.length > 0
      ? `claims the default route (all traffic) on ${tunnelDefaults
          .map((r) => state.wgNames.get(r.netif) ?? r.netif)
          .join(', ')}`
      : `claims ${tunnelRoutes.length} specific route(s), not the default route`;

  return [
    finding({
      rung: RUNG,
      key: findingKey(RUNG, interfaces.join('+'), 'route-claim'),
      severity: 'info',
      title: `Overlay ${claim}`,
      detail: [
        `Tunnel interfaces with routes installed: ${interfaces.join(', ')}.`,
        'The route table states what the tunnel CLAIMS to carry. It is not evidence that traffic moves — see the egress and handshake checks on this rung.',
      ].join(' '),
    }),
  ];
}

/** Per-tunnel health from `wg show` data. */
function interfaceFindings(state: SystemState, iface: WgInterface): Finding[] {
  const name = tunnelName(state, iface);
  if (iface.peers.length === 0) {
    return [
      finding({
        rung: RUNG,
        key: findingKey(RUNG, name, 'peers'),
        severity: 'fault',
        title: `"${name}" is up with no peers configured`,
        detail:
          'The interface exists and `wg show` can see it, but it has no peers, so there is nothing for it to carry traffic to.',
      }),
    ];
  }
  return iface.peers.map((peer, index) => peerFinding(name, peer, index));
}

/**
 * §3.3 — the blind spot.
 *
 * The absence of handshake and counter data is reported as absence, never as
 * health. After the operator's tunnels move to `wg-quick` this should not fire;
 * it stays as the regression guard for a tunnel drifting back to app
 * management, and for a second GUI-managed tunnel ever being added.
 */
function blindSpotFinding(state: SystemState, connection: NetworkConnection): Finding {
  const { why, remediation } = blindSpotCause(state);
  return finding({
    rung: RUNG,
    key: findingKey(RUNG, connection.name, 'inspectable'),
    severity: blindSpotSeverity(state),
    title: `Cannot verify that "${connection.name}" is passing traffic`,
    detail: [
      `The tunnel reports Connected and its routes are listed separately on this rung, but handshake age and byte counters are unavailable: ${why}.`,
      'Latest-handshake age is the single highest-value tunnel health signal. Without it, a tunnel that stopped passing traffic hours ago is indistinguishable from a working one.',
    ].join(' '),
    remediation,
  });
}

/**
 * PURE — how loudly to report the missing handshake signal.
 *
 * A blind spot the QUICK TIER CHOSE is coverage, not a warning. The quick run
 * already says, in `rungsSkipped` and in the coverage line, that it did not
 * look at the expensive half — reporting the consequence of that choice a
 * second time as a `warn` is the same fact twice, and the second telling drives
 * the icon.
 *
 * That is not theoretical: with the menu bar on the quick tier, a machine with
 * a healthy wg-quick tunnel up showed `!` permanently, over a remediation that
 * reads "Nothing to fix". An icon that is always `!` says nothing when
 * something is actually wrong.
 *
 * Every other cause stays `warn` — those are blind spots nobody chose.
 */
export function blindSpotSeverity(state: SystemState): 'warn' | 'info' {
  return state.wgHelperSkipped ? 'info' : 'warn';
}

/**
 * PURE — why the handshake signal is missing, and what to do about it.
 *
 * Getting this wrong is worse than saying nothing. Blaming GUI management when
 * the real cause is a permission refusal tells an operator to perform a
 * migration they have already completed — confidently, and in the tool's own
 * remediation field.
 */
export function blindSpotCause(state: SystemState): { why: string; remediation: string } {
  switch (state.wgAccess) {
    case 'denied': {
      const why =
        '`wg show` was refused — its control socket in /var/run/wireguard is owned by root and not group- or world-readable, so an unprivileged run cannot read handshake age or counters for ANY tunnel, including wg-quick tunnels';
      // Three different situations, three different things to do. Naming the
      // wrong one sends the operator to do work that changes nothing.
      if (state.wgHelperSkipped) {
        return {
          why: `${why}. This was a QUICK run, which does not invoke sudo — so the helper that can read it was deliberately not asked`,
          remediation:
            'Nothing to fix. Run the full ladder (`ws`, or open the menu) and the handshake will be read through the helper.',
        };
      }
      if (state.helperStatus === 'absent') {
        return {
          why: `${why}, and the privileged helper that would read it is not installed`,
          remediation:
            'sudo ws install-helper --commit   # installs the root-owned helper; read the plan it prints first. Until then: sudo wg show',
        };
      }
      if (state.helperStatus === 'unsafe') {
        return {
          why: `${why}, and the installed helper FAILED its ownership and mode check, so it was not used`,
          remediation:
            'Reinstall the helper — a helper the invoking user could modify is a security fault, not a fallback. `sudo ws install-helper --commit`.',
        };
      }
      return {
        why: `${why}. The helper IS installed and was tried, and it did not return the data either — so the sudoers entry is likely missing or not being read`,
        remediation:
          'Check /etc/sudoers.d/wellspring exists and that /etc/sudoers includes that directory; `sudo -n /usr/local/libexec/ws-helper wg-show` should print the tunnels with no password prompt.',
      };
    }
    case 'unavailable':
      return {
        why: 'the WireGuard command-line tools are not installed',
        remediation: 'Install wireguard-tools (`brew install wireguard-tools`).',
      };
    default:
      return {
        why: 'the tunnel is managed by a GUI application (a Network Extension configuration with no command-line presence), so `wg show` cannot see it',
        remediation:
          'Migrate the tunnel to `wg-quick` management (export the profile from the app, place the .conf with owner-only permissions, `wg-quick up <name>`) so handshake age and counters become visible.',
      };
  }
}

/** A `wg-quick` tunnel that is demonstrably up but cannot be inspected. */
function unreadableTunnelFinding(state: SystemState, name: string): Finding {
  const { why, remediation } = blindSpotCause(state);
  return finding({
    rung: RUNG,
    key: findingKey(RUNG, name, 'inspectable'),
    severity: blindSpotSeverity(state),
    title: `Cannot verify that the wg-quick tunnel "${name}" is passing traffic`,
    detail: [
      `"${name}" is up — wg-quick has it registered in /var/run/wireguard — but its handshake age and byte counters could not be read: ${why}.`,
      'This tunnel is already CLI-managed, so migrating it is not the answer; the signal exists and is simply not readable at this privilege level.',
    ].join(' '),
    remediation,
  });
}

function peerFinding(name: string, peer: WgPeer, index: number): Finding {
  // The peer's public key is stable across runs and unique within the tunnel,
  // which is what the key grammar needs; the index is only a fallback.
  const target = `${name}/${peer.publicKey || `peer${index}`}`;
  const transfer = `rx ${peer.transferRx ?? 'unknown'}, tx ${peer.transferTx ?? 'unknown'}`;

  if (peer.latestHandshakeSec === undefined) {
    return finding({
      rung: RUNG,
      key: findingKey(RUNG, target, 'handshake'),
      severity: 'fault',
      title: `Peer on "${name}" has never completed a handshake`,
      detail: `The tunnel reports Connected and its routes are installed, but this peer has no handshake at all (${transfer}). It is not carrying traffic.`,
    });
  }

  if (peer.latestHandshakeSec > STALE_HANDSHAKE_SEC) {
    return finding({
      rung: RUNG,
      key: findingKey(RUNG, target, 'handshake'),
      severity: 'fault',
      title: `"${name}" appears up but is not passing traffic`,
      detail: `Last handshake was ${peer.latestHandshakeSec}s ago (threshold ${STALE_HANDSHAKE_SEC}s); ${transfer}. Interface up, routes installed, connection state Connected — and no traffic.`,
      remediation: `sudo wg-quick down ${name} && sudo wg-quick up ${name}`,
    });
  }

  return finding({
    rung: RUNG,
    key: findingKey(RUNG, target, 'handshake'),
    severity: 'info',
    title: `"${name}" handshook ${peer.latestHandshakeSec}s ago`,
    detail: `${transfer}. Endpoint ${peer.endpoint ?? 'unknown'}; allowed IPs ${peer.allowedIps.join(', ') || 'none'}.`,
  });
}

/**
 * §3.2 — egress identity over the default path and bound to the physical
 * interface.
 *
 * When both answers agree, that is **indeterminate**, not "the overlay carries
 * nothing": a tunnel terminating on the same carrier the host already uses
 * exits by the same address either way. Reporting agreement as evidence would
 * be the single most confidently wrong thing this rung could say.
 */
export async function egressIdentityFinding(
  state: SystemState,
  deps: OverlayDeps,
): Promise<Finding | null> {
  if (tunnelDefaultRoutes(state.routes).length === 0) return null;

  const physical = physicalDefaultRoute(state.routes);
  const url = deps.egressUrl ?? DEFAULT_EGRESS_URL;
  const timeout = deps.deadline.clamp(PROBE_TIMEOUT_MS.http);

  const [viaDefault, viaPhysical] = await Promise.all([
    httpFetch(deps.run, { url }, timeout),
    physical
      ? httpFetch(deps.run, { url, boundTo: physical.netif }, timeout)
      : Promise.resolve({ result: null, http: null }),
  ]);

  const key = findingKey(RUNG, 'egress', 'identity');
  const defaultIdentity = viaDefault.http?.body.trim();
  const physicalIdentity = viaPhysical.http?.body.trim();

  if (!defaultIdentity) {
    return finding({
      rung: RUNG,
      key,
      severity: 'info',
      title: 'Egress identity could not be determined',
      detail: `No answer from ${url} over the default path, so the route table's claim cannot be corroborated either way. If lower rungs are failing, that is the reason.`,
    });
  }

  if (!physical) {
    return finding({
      rung: RUNG,
      key,
      severity: 'info',
      title: 'Egress identity has nothing to compare against',
      detail: `The overlay holds the default route and there is no non-tunnel default route to bind a comparison probe to. Egress is ${defaultIdentity}, but whether the overlay carries it cannot be established.`,
    });
  }

  if (!physicalIdentity) {
    return finding({
      rung: RUNG,
      key,
      severity: 'info',
      title: 'Egress differs from the physical path (physical path gave no answer)',
      detail: `Over the default path egress is ${defaultIdentity}; bound to ${physical.netif} there was no answer. That is consistent with the overlay carrying traffic, but a failed probe is not the same as a different answer.`,
    });
  }

  if (defaultIdentity === physicalIdentity) {
    return finding({
      rung: RUNG,
      key,
      severity: 'info',
      title: 'Egress probe is indeterminate — it cannot tell tunneled from untunneled',
      detail: `Egress identity is the same (${defaultIdentity}) over the default path and bound to ${physical.netif}. That happens when the tunnel terminates on the same carrier the host already uses. This is NOT evidence that the overlay carries traffic, and NOT evidence that it does not.`,
    });
  }

  return finding({
    rung: RUNG,
    key,
    severity: 'info',
    title: 'Egress identity corroborates the overlay',
    detail: `Over the default path egress is ${defaultIdentity}; bound to ${physical.netif} it is ${physicalIdentity}. Traffic on the default path is leaving by the overlay.`,
  });
}

/** The whole rung: configuration-derived findings plus the egress probe. */
export async function overlayRung(state: SystemState, deps: OverlayDeps): Promise<Finding[]> {
  const findings = overlayFindings(state);
  const egress = await egressIdentityFinding(state, deps);
  return egress ? [...findings, egress] : findings;
}
