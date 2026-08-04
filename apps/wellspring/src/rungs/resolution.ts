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
import { type Resolver, scopingDomains } from '../parsers';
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
 * PURE — pick a name the resolver is *expected to be able to answer*.
 *
 * A domain-scoped resolver is asked for its own zone as SOA, not A: an A query
 * for a zone apex can legitimately return an empty NOERROR, which would be a
 * false alarm from the one check that exists to catch a real empty answer.
 *
 * `alsoScopedTo` carries domains found for the same nameserver elsewhere in the
 * resolver configuration — see `scopeByNameserver`.
 */
export function queryFor(
  resolver: Resolver,
  fallbackName: string,
  alsoScopedTo: readonly string[] = [],
): ResolverQuery {
  const own = scopingDomains(resolver).filter((d) => !d.endsWith('.arpa'));
  const borrowed = alsoScopedTo.filter((d) => !d.endsWith('.arpa'));
  const domain = own[0] ?? borrowed[0];
  if (domain !== undefined) {
    const source =
      own[0] !== undefined
        ? `this resolver is scoped to ${domain}`
        : `this resolver is installed for ${domain} on its interface`;
    return {
      name: domain,
      type: 'SOA',
      because: `${source}, so it is expected to answer for it`,
    };
  }
  return {
    name: fallbackName,
    type: 'A',
    because: 'this resolver is not domain-scoped, so it is expected to answer for anything',
  };
}

/** Probe one resolver at all three depths. */
export async function probeResolver(
  resolver: Resolver,
  server: string,
  deps: ResolutionDeps,
  alsoScopedTo: readonly string[] = [],
): Promise<{ probe: DepthProbe; query: ResolverQuery }> {
  const query = queryFor(resolver, deps.probeName ?? DEFAULT_PROBE_NAME, alsoScopedTo);
  const [l3, l4, l7] = await Promise.all([
    icmpProbe(deps.run, server, deps.deadline.clamp(PROBE_TIMEOUT_MS.icmp)),
    tcpProbe(deps.run, server, DNS_PORT, deps.deadline.clamp(PROBE_TIMEOUT_MS.tcp)),
    dnsProbe(
      deps.run,
      { server, name: query.name, type: query.type },
      deps.deadline.clamp(PROBE_TIMEOUT_MS.dns),
    ),
  ]);
  return { probe: assess(server, l3, l4, l7), query };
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
): Finding {
  const origin = isOverlaySupplied(resolver) ? 'overlay-supplied' : 'host-configured';
  const key = findingKey(RUNG, server, 'answers');
  const evidence = `Asked ${query.name} ${query.type} — ${query.because}.`;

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
      const { probe, query } = await probeResolver(
        resolver,
        server,
        deps,
        scopes.get(server) ?? [],
      );
      return resolutionFinding(server, resolver, probe, query);
    }),
  );

  // Faults first — the whole point is to answer "what do I look at next".
  return findings.sort((a, b) => Number(isFaultFinding(b)) - Number(isFaultFinding(a)));
}

function isFaultFinding(f: Finding): boolean {
  return f.severity === 'fault' || (f.depths !== undefined && isFault(f.depths.verdict));
}
