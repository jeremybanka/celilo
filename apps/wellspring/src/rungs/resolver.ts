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

export function resolverRung(state: SystemState): Finding[] {
  return [
    ...precedenceFinding(state),
    ...dhcpDivergenceFindings(state),
    ...overlayPrecedenceFindings(state),
  ];
}
