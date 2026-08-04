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
  return state.dns.resolvers.filter(isEffective).sort((a, b) => a.order - b.order);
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
    return `order ${r.order}: ${r.nameservers.join(', ')}${via} for ${describeScope(r)}`;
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
  const findings: Finding[] = [];
  for (const service of state.services) {
    if (service.device === '') continue;
    const configured = state.configuredDns.get(service.name) ?? [];
    if (configured.length === 0) continue;

    const offered = state.dhcp.get(service.device)?.dhcpNameservers ?? [];
    if (offered.length === 0) continue;

    const extra = configured.filter((address) => !offered.includes(address));
    if (extra.length === 0) continue;

    findings.push(
      finding({
        rung: RUNG,
        key: findingKey(RUNG, service.name, 'dhcp-divergence'),
        severity: 'warn',
        title: `"${service.name}" is configured with a resolver DHCP did not offer`,
        detail: [
          `Configured on the service: ${configured.join(', ')}.`,
          `Offered by the DHCP lease on ${service.device}: ${offered.join(', ')}.`,
          `Not in the offer: ${extra.join(', ')}.`,
          'A manual override outlives the network it was set for, and nothing on the machine records when or why it was set.',
        ].join(' '),
        remediation: `networksetup -setdnsservers ${JSON.stringify(service.name)} Empty   # revert to the DHCP-supplied resolvers`,
      }),
    );
  }
  return findings;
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
    const displaced = hostConfigured.filter((r) => r.order > overlay.order);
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
          `${overlay.nameservers.join(', ')} arrived via ${overlay.ifName ?? 'an overlay'} at order ${overlay.order}.`,
          `It displaces ${displaced.map((r) => `${r.nameservers.join(', ')} (order ${r.order})`).join('; ')}.`,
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
