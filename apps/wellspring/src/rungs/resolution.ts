/**
 * The **resolution** rung — a resolver is verified by its answers, not by its
 * reachability.
 *
 * This is where the founding observation lands. An overlay-supplied resolver
 * replied to ICMP, accepted TCP on port 53, and returned an empty answer for
 * the very domain it was scoped to. Both shallow depths were green. Only asking
 * it a question it was supposed to be able to answer found the fault.
 *
 * So every resolver in the effective set gets a real query, and the depth
 * disagreement — not the ICMP result — produces the verdict.
 */

import { type DepthProbe, assess, isFault } from '../depth';
import type { CommandRunner, Deadline } from '../exec';
import { type Finding, finding, findingKey } from '../findings';
import { type Resolver, isTunnelInterface, scopingDomains } from '../parsers';
import { PROBE_TIMEOUT_MS, dnsProbe, icmpProbe, tcpProbe } from '../probes';
import type { SystemState } from '../state';
import { effectiveResolvers, isOverlaySupplied } from './resolver';

const RUNG = 'resolution';
const DNS_PORT = 53;

/**
 * The name asked of a resolver that is not domain-scoped.
 *
 * RFC 2606 reserves `example.com`, so it resolves everywhere and belongs to no
 * one — the point being that a *role* ("a name any resolver should answer") is
 * what matters, not this particular name. Override it when a network is
 * expected to be able to answer something more meaningful.
 */
export const DEFAULT_PROBE_NAME = 'example.com';

export interface ResolutionDeps {
  run: CommandRunner;
  deadline: Deadline;
  probeName?: string;
}

export interface ResolverQuery {
  name: string;
  type: string;
  /** Why this name was chosen, for the finding's evidence. */
  because: string;
}

/**
 * PURE — index the interface-scoped section of `scutil --dns` by nameserver.
 *
 * An overlay's resolver frequently appears TWICE: once in the default set as an
 * unscoped supplemental entry (which is what outranks everything), and once in
 * the scoped section carrying the domains it was actually installed for. Only
 * the second entry says what the resolver is *supposed to be able to answer*.
 *
 * Missing this is not cosmetic. It is the difference between asking the
 * founding observation's resolver a question it should answer and asking it a
 * question it happens to forward correctly — that is, between catching the
 * fault and reporting the resolver healthy.
 */
export function scopeByNameserver(state: SystemState): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const resolver of state.dns.scoped) {
    const domains = scopingDomains(resolver);
    if (domains.length === 0) continue;
    for (const nameserver of resolver.nameservers) {
      index.set(nameserver, [...new Set([...(index.get(nameserver) ?? []), ...domains])]);
    }
  }
  return index;
}

/**
 * PURE — is this resolver *declared* to handle its domains, or merely sitting
 * next to a search list?
 *
 * `domain :` on a Supplemental or Scoped resolver is a scoping statement: macOS
 * will send that domain's queries here. `search domain[n] :` on a plain primary
 * resolver is **name completion** — a suffix tried for unqualified names — and
 * says nothing about what the resolver serves.
 *
 * Conflating them means asking a public recursive resolver for the SOA of a
 * private zone and calling the NXDOMAIN a fault. Observed: `wg-quick` sets a
 * search domain system-wide via `networksetup`, so every resolver on the
 * machine appears "scoped" to it, including `1.1.1.1`.
 */
export function isDeclaredForItsDomains(resolver: Resolver): boolean {
  if (resolver.domain !== undefined) return true;
  if (resolver.ifName !== undefined && isTunnelInterface(resolver.ifName)) return true;
  return resolver.flags.some((f) => f === 'Supplemental' || f === 'Scoped');
}

/** PURE — how the zone check went, for the evidence line. */
function describeZone(zone: ZoneCheck | null): string {
  if (!zone) return '';
  if (zone.probe.l7.outcome === 'ok') return ` Also answered for ${zone.domain}.`;
  if (zone.declared) {
    return ` It is declared for ${zone.domain} and did NOT answer for it: ${zone.probe.l7.detail}.`;
  }
  // The distinction that stops a public resolver being faulted for a private
  // zone it never claimed.
  return ` It did not answer for ${zone.domain}, but it is not declared to serve that domain — the name is only a search-list suffix, so this is expected and is NOT a fault.`;
}

/** PURE — the domains worth asking this resolver about, `.arpa` excluded. */
export function probeDomains(resolver: Resolver, alsoScopedTo: readonly string[] = []): string[] {
  const all = [...scopingDomains(resolver), ...alsoScopedTo];
  return [...new Set(all.filter((d) => !d.endsWith('.arpa')))];
}

/**
 * PURE — the question every resolver gets asked, regardless of scope.
 *
 * A general name any resolver should be able to answer. The zone-specific
 * question is asked separately, so a resolver is never judged solely on a
 * domain it never claimed to serve.
 */
export function queryFor(resolver: Resolver, fallbackName: string): ResolverQuery {
  const declared = isDeclaredForItsDomains(resolver) ? 'declared for specific domains, and ' : '';
  return {
    name: fallbackName,
    type: 'A',
    because: `${declared}expected to resolve a general name`,
  };
}

/**
 * The zone-specific question, asked separately from the general one.
 *
 * `declared` records whether the resolver actually claims this domain. Failing
 * a zone you serve is a fault; failing a zone that merely appears in the
 * system's search list is not, because you were never asked to serve it.
 */
export interface ZoneCheck {
  domain: string;
  declared: boolean;
  /**
   * The zone query at full depth: the SAME L3/L4 results as the general probe
   * (it is the same host), with the zone's L7 answer. So a resolver that pings,
   * accepts TCP/53 and returns nothing for its own zone produces
   * `service-misconfigured` here — the founding observation, exactly.
   */
  probe: DepthProbe;
}

/** Probe one resolver at all three depths, plus its zone where it has one. */
export async function probeResolver(
  resolver: Resolver,
  server: string,
  deps: ResolutionDeps,
  alsoScopedTo: readonly string[] = [],
): Promise<{ probe: DepthProbe; query: ResolverQuery; zone: ZoneCheck | null }> {
  const query = queryFor(resolver, deps.probeName ?? DEFAULT_PROBE_NAME);
  const domain = probeDomains(resolver, alsoScopedTo)[0];

  const [l3, l4, l7, zoneResult] = await Promise.all([
    icmpProbe(deps.run, server, deps.deadline.clamp(PROBE_TIMEOUT_MS.icmp)),
    tcpProbe(deps.run, server, DNS_PORT, deps.deadline.clamp(PROBE_TIMEOUT_MS.tcp)),
    dnsProbe(
      deps.run,
      { server, name: query.name, type: query.type },
      deps.deadline.clamp(PROBE_TIMEOUT_MS.dns),
    ),
    // SOA, not A: a zone apex can legitimately have no A record, and an empty
    // NOERROR from that would false-alarm the check that catches a real one.
    domain === undefined
      ? Promise.resolve(null)
      : dnsProbe(
          deps.run,
          { server, name: domain, type: 'SOA' },
          deps.deadline.clamp(PROBE_TIMEOUT_MS.dns),
        ),
  ]);

  const zone: ZoneCheck | null =
    domain === undefined || zoneResult === null
      ? null
      : {
          domain,
          declared: isDeclaredForItsDomains(resolver),
          probe: assess(server, l3, l4, zoneResult),
        };
  return { probe: assess(server, l3, l4, l7), query, zone };
}

/**
 * PURE — turn a depth probe of a resolver into a finding.
 *
 * The verdict comes from `assess`; this function never looks at `probe.l3`.
 * That is the point of the rung, and `gates.test.ts` enforces it.
 */
export function resolutionFinding(
  server: string,
  resolver: Resolver,
  probe: DepthProbe,
  query: ResolverQuery,
  zone: ZoneCheck | null = null,
): Finding {
  const origin = isOverlaySupplied(resolver) ? 'overlay-supplied' : 'host-configured';
  const key = findingKey(RUNG, server, 'answers');
  const evidence = `Asked ${query.name} ${query.type} — ${query.because}.${describeZone(zone)}`;

  // A resolver that answers generally but not for a zone it is DECLARED to
  // serve is the founding observation, and outranks a healthy general answer.
  if (zone?.declared && zone.probe.l7.outcome !== 'ok' && !isFault(probe.verdict)) {
    return finding({
      rung: RUNG,
      key,
      severity: 'fault',
      title: `The ${origin} resolver ${server} does not answer for ${zone.domain}, the zone it is installed for`,
      detail: `${evidence} It resolves general names correctly, so it is neither unreachable nor dead — it is not serving the zone it was put there to serve.`,
      depths: zone.probe,
    });
  }

  switch (probe.verdict) {
    case 'service-misconfigured':
      return finding({
        rung: RUNG,
        key,
        severity: 'fault',
        title: `The ${origin} resolver ${server} is reachable but does not answer`,
        detail: `${evidence} It is NOT unreachable — a transport connection to port ${DNS_PORT} succeeded. The service itself is misconfigured or has no data for this name.`,
        depths: probe,
      });
    case 'intercepted':
      return finding({
        rung: RUNG,
        key,
        severity: 'fault',
        title: `The ${origin} resolver ${server} is answering with someone else's data`,
        detail: `${evidence} The exchange succeeded and the answer was wrong.`,
        depths: probe,
      });
    case 'port-filtered':
      return finding({
        rung: RUNG,
        key,
        severity: 'fault',
        title: `Port ${DNS_PORT} on the ${origin} resolver ${server} is filtered`,
        detail: `${evidence} The host answers but the port does not — a local packet filter, an application firewall, or a remote policy. The host is not down.`,
        depths: probe,
      });
    case 'unreachable':
      return finding({
        rung: RUNG,
        key,
        severity: 'fault',
        title: `The ${origin} resolver ${server} is unreachable`,
        detail: `${evidence} Nothing answered at any depth.`,
        depths: probe,
      });
    case 'healthy-icmp-filtered':
      return finding({
        rung: RUNG,
        key,
        severity: 'info',
        title: `The ${origin} resolver ${server} answers correctly (ICMP filtered)`,
        detail: `${evidence} It does not reply to ping, which is not a fault — plenty of hosts drop ICMP and work perfectly.`,
        depths: probe,
      });
    case 'healthy':
      return finding({
        rung: RUNG,
        key,
        severity: 'info',
        title: `The ${origin} resolver ${server} answers correctly`,
        detail: evidence,
        depths: probe,
      });
    default:
      return finding({
        rung: RUNG,
        key,
        severity: 'warn',
        title: `The ${origin} resolver ${server} could not be assessed`,
        detail: `${evidence} Not enough probes produced a result to say anything about it.`,
        depths: probe,
      });
  }
}

export async function resolutionRung(state: SystemState, deps: ResolutionDeps): Promise<Finding[]> {
  // One finding per resolver address; the same address appearing in both the
  // default and scoped sections is one server, not two.
  const seen = new Set<string>();
  const targets: Array<{ resolver: Resolver; server: string }> = [];
  for (const resolver of effectiveResolvers(state)) {
    for (const server of resolver.nameservers) {
      if (seen.has(server)) continue;
      seen.add(server);
      targets.push({ resolver, server });
    }
  }

  const scopes = scopeByNameserver(state);
  const findings = await Promise.all(
    targets.map(async ({ resolver, server }) => {
      const { probe, query, zone } = await probeResolver(
        resolver,
        server,
        deps,
        scopes.get(server) ?? [],
      );
      return resolutionFinding(server, resolver, probe, query, zone);
    }),
  );

  // Faults first — the whole point is to answer "what do I look at next".
  return findings.sort((a, b) => Number(isFaultFinding(b)) - Number(isFaultFinding(a)));
}

function isFaultFinding(f: Finding): boolean {
  return f.severity === 'fault' || (f.depths !== undefined && isFault(f.depths.verdict));
}
