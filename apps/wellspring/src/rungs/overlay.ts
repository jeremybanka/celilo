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
}

export function overlayFindings(state: SystemState): Finding[] {
  const connected = state.connections.filter((c) => c.state === 'Connected');
  const findings: Finding[] = [];

  findings.push(...routeClaimFindings(state));
  for (const connection of connected) {
    findings.push(...tunnelFindings(state, connection));
  }
  return findings;
}

/** What the route table says the overlay has claimed. Always available. */
function routeClaimFindings(state: SystemState): Finding[] {
  const tunnelDefaults = tunnelDefaultRoutes(state.routes);
  const tunnelRoutes = state.routes.filter((r) => isTunnelInterface(r.netif));
  if (tunnelRoutes.length === 0) return [];

  const interfaces = [...new Set(tunnelRoutes.map((r) => r.netif))];
  const claim =
    tunnelDefaults.length > 0
      ? `claims the default route (all traffic) on ${tunnelDefaults.map((r) => r.netif).join(', ')}`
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

/** Per-tunnel health, or an explicit statement that it cannot be assessed. */
function tunnelFindings(state: SystemState, connection: NetworkConnection): Finding[] {
  // macOS does not expose which utun a Network-Extension tunnel owns, so a
  // connected connection is matched to wg data by name where wg can see it at
  // all. When wg sees nothing, that IS the finding.
  const wgIface = state.wg.find((i) => i.name === connection.name) ?? state.wg[0];

  if (!wgIface) {
    return [blindSpotFinding(state, connection)];
  }

  return wgIface.peers.map((peer, index) => peerFinding(connection, peer, index));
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
  const why = state.wgAvailable
    ? 'the tunnel is managed by a GUI application (a Network Extension configuration with no command-line presence), so `wg show` cannot see it'
    : 'the WireGuard command-line tools are not installed';
  return finding({
    rung: RUNG,
    key: findingKey(RUNG, connection.name, 'inspectable'),
    severity: 'warn',
    title: `Cannot verify that "${connection.name}" is passing traffic`,
    detail: [
      `The tunnel reports Connected and its routes are listed separately on this rung, but handshake age and byte counters are unavailable: ${why}.`,
      'Latest-handshake age is the single highest-value tunnel health signal. Without it, a tunnel that stopped passing traffic hours ago is indistinguishable from a working one.',
    ].join(' '),
    remediation:
      'Migrate the tunnel to `wg-quick` management (export the profile from the app, place the .conf with owner-only permissions, `wg-quick up <name>`) so handshake age and counters become visible.',
  });
}

function peerFinding(connection: NetworkConnection, peer: WgPeer, index: number): Finding {
  // The peer's public key is stable across runs and unique within the tunnel,
  // which is what the key grammar needs; the index is only a fallback.
  const target = `${connection.name}/${peer.publicKey || `peer${index}`}`;
  const transfer = `rx ${peer.transferRx ?? 'unknown'}, tx ${peer.transferTx ?? 'unknown'}`;

  if (peer.latestHandshakeSec === undefined) {
    return finding({
      rung: RUNG,
      key: findingKey(RUNG, target, 'handshake'),
      severity: 'fault',
      title: `Peer on "${connection.name}" has never completed a handshake`,
      detail: `The tunnel reports Connected and its routes are installed, but this peer has no handshake at all (${transfer}). It is not carrying traffic.`,
    });
  }

  if (peer.latestHandshakeSec > STALE_HANDSHAKE_SEC) {
    return finding({
      rung: RUNG,
      key: findingKey(RUNG, target, 'handshake'),
      severity: 'fault',
      title: `"${connection.name}" appears up but is not passing traffic`,
      detail: `Last handshake was ${peer.latestHandshakeSec}s ago (threshold ${STALE_HANDSHAKE_SEC}s); ${transfer}. Interface up, routes installed, connection state Connected — and no traffic.`,
      remediation: `sudo wg-quick down ${connection.name} && sudo wg-quick up ${connection.name}`,
    });
  }

  return finding({
    rung: RUNG,
    key: findingKey(RUNG, target, 'handshake'),
    severity: 'info',
    title: `"${connection.name}" handshook ${peer.latestHandshakeSec}s ago`,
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
