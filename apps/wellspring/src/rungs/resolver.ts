/**
 * The **resolver** rung — who will actually answer, and who they displaced.
 *
 * Two of the three checks here are entirely stateless, which is why they are
 * the highest-value checks in the tool: they need no prior observation, no
 * journal, and no daemon. The configured-versus-offered diff catches an
 * override whose origin has been forgotten, and the precedence check catches an
 * overlay resolver that is answering for everything without anything in the
 * host's own configuration saying so.
 */

import { type Finding, finding, findingKey } from '../findings';
import { type Resolver, isMulticast, isTunnelInterface, scopingDomains } from '../parsers';
import type { SystemState } from '../state';

const RUNG = 'resolver';

/** True for a resolver that will actually be consulted for unicast queries. */
export function isEffective(resolver: Resolver): boolean {
  return !isMulticast(resolver) && resolver.nameservers.length > 0;
}

/** True for a resolver macOS learned from an overlay's tunnel interface. */
export function isOverlaySupplied(resolver: Resolver): boolean {
  return resolver.ifName !== undefined && isTunnelInterface(resolver.ifName);
}

/**
 * §3.4 — the effective resolver set, in the order macOS will consult it.
 * Lower `order` wins; that number, not the host's configuration, is what
 * decides who answers.
 */
export function effectiveResolvers(state: SystemState): Resolver[] {
  return state.dns.resolvers.filter(isEffective).sort((a, b) => rank(a) - rank(b));
}

/** An omitted `order` means macOS did not rank it — it is the primary. */
function rank(resolver: Resolver): number {
  return resolver.order ?? 0;
}

/** How to state a resolver's precedence without inventing a number for it. */
function describeOrder(resolver: Resolver): string {
  return resolver.order === undefined ? 'no order given (primary)' : `order ${resolver.order}`;
}

function describeScope(resolver: Resolver): string {
  const domains = scopingDomains(resolver);
  return domains.length === 0 ? 'all queries' : domains.join(', ');
}

function precedenceFinding(state: SystemState): Finding[] {
  const effective = effectiveResolvers(state);
  if (effective.length === 0) {
    return [
      finding({
        rung: RUNG,
        key: findingKey(RUNG, 'effective', 'precedence'),
        severity: 'fault',
        title: 'No unicast resolver is configured',
        detail: 'The effective resolver set is empty, so no name will resolve.',
      }),
    ];
  }

  const lines = effective.map((r) => {
    const via = r.ifName ? ` via ${r.ifName}` : '';
    return `${describeOrder(r)}: ${r.nameservers.join(', ')}${via} for ${describeScope(r)}`;
  });
  const first = effective[0];

  return [
    finding({
      rung: RUNG,
      key: findingKey(RUNG, 'effective', 'precedence'),
      severity: 'info',
      title: `${first?.nameservers.join(', ')} will answer first (for ${describeScope(first as Resolver)})`,
      detail: lines.join('\n'),
    }),
  ];
}

/**
 * §3.5 — configured resolvers reconciled against what DHCP offered.
 *
 * Stateless by requirement. An empty configured set means the service defers to
 * DHCP, which is the *absence* of a divergence, not a divergence.
 */
export function dhcpDivergenceFindings(state: SystemState): Finding[] {
  const byTunnel = wgQuickImposedResolvers(state);
  const findings: Finding[] = [];
  for (const service of state.services) {
    if (service.device === '') continue;
    const configured = state.configuredDns.get(service.name) ?? [];
    if (configured.length === 0) continue;

    const offered = state.dhcp.get(service.device)?.dhcpNameservers ?? [];
    if (offered.length === 0) continue;

    const extra = configured.filter((address) => !offered.includes(address));
    if (extra.length === 0) continue;

    // An override an active tunnel imposed is not a forgotten one, and the
    // revert below would break it. Say who set it and how to undo it properly.
    // The tunnel NAME, not the resolver address — this string goes into a
    // command the operator is invited to run.
    const imposedBy = extra.every((a) => byTunnel.has(a)) ? state.wgQuickTunnels.join(' ') : null;
    if (imposedBy) {
      findings.push(
        finding({
          rung: RUNG,
          key: findingKey(RUNG, service.name, 'dhcp-divergence'),
          severity: 'info',
          title: `"${service.name}" uses ${configured.join(', ')}, imposed by the active wg-quick tunnel (DHCP offers ${offered.join(', ')})`,
          detail: [
            `Configured on the service: ${configured.join(', ')}; the DHCP lease on ${service.device} offered ${offered.join(', ')}.`,
            `The difference (${extra.join(', ')}) was applied by wg-quick when the tunnel came up — it rewrites the configured resolver on EVERY network service and restores the previous value on \`wg-quick down\`.`,
            'Expected while the tunnel is up. It becomes a real fault if the tunnel goes down without a clean teardown, since the restore never runs.',
          ].join(' '),
          remediation: `sudo wg-quick down ${imposedBy}   # restores the previous resolvers; do NOT clear them by hand while the tunnel is up`,
        }),
      );
      continue;
    }

    findings.push(
      finding({
        rung: RUNG,
        key: findingKey(RUNG, service.name, 'dhcp-divergence'),
        severity: 'warn',
        // Deliberately symmetric. The earlier wording called the host-side
        // value an "override" and offered only the revert, which frames DHCP as
        // authoritative — and that is an assumption, not an observation. On the
        // machine this tool was built against, the host-side resolver was a
        // deliberately configured internal split-horizon resolver and the DHCP
        // server was the side that was wrong; reverting would have destroyed
        // internal name resolution AND silenced this finding, since the two
        // would then agree. A tool that talks an operator into breaking
        // something and then reports clean is worse than one that says nothing.
        // The values go in the TITLE, not only the detail. The question this
        // finding provokes is "disagree how?", and a list view that cannot
        // answer it makes the operator go looking.
        title: `"${service.name}" uses ${configured.join(', ')} but its DHCP lease offers ${offered.join(', ')}`,
        detail: [
          `Configured on the service: ${configured.join(', ')}.`,
          `Offered by the DHCP lease on ${service.device}: ${offered.join(', ')}.`,
          `Only on the service, not in the offer: ${extra.join(', ')}.`,
          'Which side is wrong depends on intent, which is not readable from the machine.',
          `If ${extra.join(', ')} is deliberate — an internal or split-horizon resolver — then the DHCP server is the side to fix, so that every device on this network gets it.`,
          'If it is a leftover from some other network, the service is the side to fix. An override outlives the network it was set for, and nothing here records when or why it was set.',
        ].join(' '),
        remediation: [
          `Fix the DHCP server to offer ${extra.join(', ')} — if the resolver is deliberate.`,
          `OR: networksetup -setdnsservers ${JSON.stringify(service.name)} Empty — if it is a leftover. This DROPS ${extra.join(', ')}; check what resolves only through it first.`,
        ].join('\n      '),
      }),
    );
  }
  return findings;
}

/**
 * PURE — resolvers that an active `wg-quick` tunnel put there.
 *
 * `wg-quick`'s macOS `set_dns` applies the config's `DNS =` to **every** network
 * service via `networksetup`, and `del_dns` puts the originals back on `down`.
 * The config itself is root-readable only, so the signature is used instead: a
 * tunnel is up, and one identical resolver set has been applied across every
 * service that has a device. A hand-set override is normally on one service.
 *
 * ponytail: signature-matching, because the authoritative answer lives in a
 * root-only file. Read the `DNS =` line directly once the §8 helper can.
 */
export function wgQuickImposedResolvers(state: SystemState): Set<string> {
  const imposed = new Set<string>();
  if (state.wgQuickTunnels.length === 0) return imposed;

  const withDevice = state.services.filter((s) => s.device !== '');
  if (withDevice.length < 2) return imposed;

  const sets = withDevice.map((s) => [...(state.configuredDns.get(s.name) ?? [])].sort().join(','));
  const first = sets[0];
  if (!first || sets.some((s) => s !== first)) return imposed;

  for (const address of first.split(',').filter(Boolean)) imposed.add(address);
  return imposed;
}

/**
 * §3.6 — an overlay-supplied resolver that outranks the host's configured one.
 *
 * Surfaced explicitly because the effective resolver is not discoverable from
 * the host's own configuration: `networksetup -getdnsservers` will happily
 * report the resolver that is being displaced.
 */
export function overlayPrecedenceFindings(state: SystemState): Finding[] {
  const effective = effectiveResolvers(state);
  const overlaySupplied = effective.filter(isOverlaySupplied);
  const hostConfigured = effective.filter((r) => !isOverlaySupplied(r));
  if (overlaySupplied.length === 0 || hostConfigured.length === 0) return [];

  const findings: Finding[] = [];
  for (const overlay of overlaySupplied) {
    const displaced = hostConfigured.filter((r) => rank(r) > rank(overlay));
    if (displaced.length === 0) continue;

    // The overlay resolver's own scope, from the scoped section where macOS
    // records it — the default section often omits it, which makes the resolver
    // look like it answers everything when it is domain-scoped, and vice versa.
    const scoped = state.dns.scoped.find((r) =>
      r.nameservers.some((ns) => overlay.nameservers.includes(ns)),
    );
    const domains = scopingDomains(overlay);
    const scopeText =
      domains.length > 0
        ? `for ${domains.join(', ')}`
        : scoped && scopingDomains(scoped).length > 0
          ? `for all queries (its interface-scoped entry names ${scopingDomains(scoped).join(', ')}, but the supplemental entry that outranks is unscoped)`
          : 'for all queries';

    findings.push(
      finding({
        rung: RUNG,
        key: findingKey(RUNG, overlay.nameservers.join(','), 'outranks-configured'),
        severity: 'warn',
        title: `An overlay-supplied resolver answers before the configured one, ${scopeText}`,
        detail: [
          `${overlay.nameservers.join(', ')} arrived via ${overlay.ifName ?? 'an overlay'} at ${describeOrder(overlay)}.`,
          `It displaces ${displaced.map((r) => `${r.nameservers.join(', ')} (${describeOrder(r)})`).join('; ')}.`,
          "Nothing in the host's own DNS configuration reveals this — the displaced resolver is what `networksetup -getdnsservers` reports.",
        ].join(' '),
      }),
    );
  }
  return findings;
}

/**
 * `/etc/resolver/*` — the per-domain resolver overrides, as written and as
 * actually in effect.
 *
 * This is a canonical macOS facility (`man 5 resolver`) and the cheap way to
 * get split-horizon resolution: a file named after a domain, naming the
 * resolver for it. Unlike a tunnel's `DNS =` line it costs nothing ongoing —
 * there is no monitor and nothing re-applied on a timer.
 *
 * It is reported because it is easy to FORGET. Six files in /etc quietly
 * shaping every lookup, written months ago, are exactly the kind of
 * configuration nobody remembers and nothing surfaces. `scutil --dns` does
 * show the resulting resolvers, but it shows them indistinguishably from a
 * VPN's supplemental ones, so it answers "what is scoped" without ever
 * answering "and which of these did I write".
 *
 * The second half is the part worth having. A file existing is not evidence
 * that macOS is using it: a malformed line, or a resolver that outranks it,
 * leaves the file sitting there looking authoritative and doing nothing. So
 * each declared domain is checked against what `scutil --dns` actually reports.
 */
export function etcResolverFindings(state: SystemState): Finding[] {
  if (state.etcResolver.length === 0) return [];

  /** Every domain macOS reports a resolver for, to the nameservers serving it. */
  const inEffect = new Map<string, string[]>();
  for (const resolver of [...state.dns.resolvers, ...state.dns.scoped]) {
    for (const domain of scopingDomains(resolver)) {
      inEffect.set(domain, [...(inEffect.get(domain) ?? []), ...resolver.nameservers]);
    }
  }

  const findings: Finding[] = [
    finding({
      rung: RUNG,
      key: findingKey(RUNG, 'etc-resolver', 'declared'),
      severity: 'info',
      title: `${state.etcResolver.length} per-domain resolver override(s) in /etc/resolver`,
      detail: state.etcResolver
        .map((entry) =>
          entry.unreadable
            ? `${entry.domain}: unreadable`
            : `${entry.domain} -> ${entry.nameservers.join(', ') || 'no nameserver declared'}`,
        )
        .join(' · '),
    }),
  ];

  for (const entry of state.etcResolver) {
    // Listable but not readable: we cannot say whether it is right, and saying
    // nothing would read as saying it is fine.
    if (entry.unreadable) continue;

    if (entry.nameservers.length === 0) {
      findings.push(
        finding({
          rung: RUNG,
          key: findingKey(RUNG, entry.domain, 'override-empty'),
          severity: 'warn',
          title: `/etc/resolver/${entry.domain} declares no nameserver`,
          detail:
            'The file exists, so it looks configured, but it names no resolver and therefore changes nothing. Each line is a directive; the one that matters here is "nameserver <address>".',
          remediation: `Put a line reading "nameserver <address>" in /etc/resolver/${entry.domain}, or delete the file if the override is no longer wanted.`,
        }),
      );
      continue;
    }

    const serving = inEffect.get(entry.domain);
    if (serving === undefined) {
      findings.push(
        finding({
          rung: RUNG,
          key: findingKey(RUNG, entry.domain, 'override-inert'),
          severity: 'warn',
          title: `/etc/resolver/${entry.domain} is not in effect`,
          detail: `The file names ${entry.nameservers.join(', ')}, but scutil --dns reports no resolver scoped to ${entry.domain} at all. The file is being written and not read: queries for that domain are going wherever the default resolver sends them.`,
          remediation: `Check the file is named exactly "${entry.domain}" with no .conf suffix, and that it is readable by all. A resolver file is picked up without a restart, so one that has never taken effect is malformed rather than merely stale.`,
        }),
      );
      continue;
    }

    // Scoped, but by somebody else's nameserver: the override lost a
    // precedence contest rather than failing to load, which is a different
    // fault with a different fix.
    if (!entry.nameservers.some((ns) => serving.includes(ns))) {
      findings.push(
        finding({
          rung: RUNG,
          key: findingKey(RUNG, entry.domain, 'override-displaced'),
          severity: 'warn',
          title: `/etc/resolver/${entry.domain} is displaced`,
          detail: `The file names ${entry.nameservers.join(', ')}, but ${entry.domain} is actually being served by ${serving.join(', ')}. Something else claimed the same domain at a winning order — most often a VPN's supplemental resolver.`,
          remediation: `Compare the "order" values in scutil --dns for ${entry.domain}: lower wins. If a tunnel is imposing the other resolver, that tunnel's configuration is what to change, not this file.`,
        }),
      );
    }
  }

  return findings;
}

export function resolverRung(state: SystemState): Finding[] {
  return [
    ...precedenceFinding(state),
    ...dhcpDivergenceFindings(state),
    ...overlayPrecedenceFindings(state),
    ...etcResolverFindings(state),
  ];
}
