/**
 * The depth primitive — wellspring's core mechanism. Everything else consumes
 * it.
 *
 * `ping` is the least trustworthy signal in network diagnosis, in BOTH
 * directions. It succeeds for hosts whose service is dead, and it fails for
 * hosts that are perfectly healthy but drop ICMP. So reachability is never a
 * boolean: it is probed at three depths — L3 (ICMP echo), L4 (transport
 * connect), L7 (an exchange in the target's own protocol) — and **the
 * disagreement between depths is the diagnosis**.
 *
 * The founding observation this exists for: an overlay-supplied resolver that
 * replied to ICMP, accepted TCP on port 53, and returned an EMPTY answer for
 * the very domain it was scoped to. Two green rungs above a dead service.
 *
 * Consequence, enforced by `gates.test.ts`: **no rung may conclude
 * reachability from the L3 result alone.** Rungs consume `verdict`; they do not
 * read `l3`.
 */

export type Depth = 'l3' | 'l4' | 'l7';

/**
 * - `ok` — the exchange happened and the answer was what we expected.
 * - `fail` — no exchange, or an answer that is unusable (empty, error rcode).
 * - `unexpected` — the exchange *succeeded* but the answer is wrong. This is
 *   the captive-intercept signature and it is not the same as `fail`.
 * - `skipped` — not probed (no probe defined, or the run budget was spent).
 */
export type DepthOutcome = 'ok' | 'fail' | 'unexpected' | 'skipped';

export interface DepthResult {
  depth: Depth;
  outcome: DepthOutcome;
  /** What actually happened, in the target's own vocabulary. */
  detail: string;
  latencyMs?: number;
}

export type ReachabilityVerdict =
  /** All probed depths agree: working. */
  | 'healthy'
  /** ICMP dropped, transport and protocol both fine. **Not a fault.** */
  | 'healthy-icmp-filtered'
  /** Reachable, not working — the founding observation. */
  | 'service-misconfigured'
  /** Everything "succeeds", the answer is someone else's. */
  | 'intercepted'
  /** Host answers, port does not — local pf / app firewall / remote policy. */
  | 'port-filtered'
  /** Routing failure or host down. */
  | 'unreachable'
  /** Transport connected, nothing spoke the protocol. Insufficient evidence. */
  | 'transport-only'
  /** Not enough probes ran to say anything. */
  | 'unknown';

export interface DepthProbe {
  /** What was probed, as a role-named string ("overlay-supplied resolver"). */
  target: string;
  l3: DepthResult;
  l4: DepthResult;
  l7: DepthResult;
  verdict: ReachabilityVerdict;
  /** The shallowest depth that did not come back `ok`, if any. */
  firstFailingDepth: Depth | null;
  /** ICMP did not answer while a deeper probe did. An observation, not a fault. */
  icmpFiltered: boolean;
}

export function skipped(depth: Depth, why = 'not probed'): DepthResult {
  return { depth, outcome: 'skipped', detail: why };
}

/**
 * PURE — the verdict table from design.md.
 *
 * | L3 | L4 | L7 | verdict |
 * |----|----|----|---------|
 * | ok | ok | ok | healthy |
 * | ok | ok | fail | service-misconfigured |
 * | ok | ok | unexpected | intercepted |
 * | ok | fail | — | port-filtered |
 * | fail | ok | ok | **healthy-icmp-filtered — not a fault** |
 * | fail | fail | — | unreachable |
 *
 * L3 appears in exactly two places, and in neither does it decide on its own:
 * it separates `port-filtered` from `unreachable` once L4 has already failed,
 * and it annotates an otherwise-healthy result as ICMP-filtered.
 */
export function verdictFor(
  l3: DepthOutcome,
  l4: DepthOutcome,
  l7: DepthOutcome,
): ReachabilityVerdict {
  // A successful protocol exchange proves transport, whatever L4 reported.
  if (l7 === 'ok') return l3 === 'ok' ? 'healthy' : 'healthy-icmp-filtered';
  if (l7 === 'unexpected') return 'intercepted';

  if (l4 === 'ok') return l7 === 'fail' ? 'service-misconfigured' : 'transport-only';
  if (l4 === 'fail') return l3 === 'ok' ? 'port-filtered' : 'unreachable';

  // L4 skipped and no usable L7 result: we genuinely do not know. Saying
  // "unreachable" here on the strength of ICMP is the exact mistake this
  // module exists to prevent.
  return 'unknown';
}

/** PURE — verdicts that mean something is wrong. `unknown` is not a fault. */
export function isFault(verdict: ReachabilityVerdict): boolean {
  return (
    verdict === 'service-misconfigured' ||
    verdict === 'intercepted' ||
    verdict === 'port-filtered' ||
    verdict === 'unreachable'
  );
}

/** PURE — assemble three depth results into a probe with its verdict. */
export function assess(
  target: string,
  l3: DepthResult,
  l4: DepthResult,
  l7: DepthResult,
): DepthProbe {
  const verdict = verdictFor(l3.outcome, l4.outcome, l7.outcome);
  const firstFailing = [l3, l4, l7].find((d) => d.outcome === 'fail' || d.outcome === 'unexpected');
  return {
    target,
    l3,
    l4,
    l7,
    verdict,
    firstFailingDepth: firstFailing?.depth ?? null,
    icmpFiltered: l3.outcome === 'fail' && (l4.outcome === 'ok' || l7.outcome === 'ok'),
  };
}

/** PURE — a one-line rendering of what the depths disagreed about. */
export function explainDepths(probe: DepthProbe): string {
  const parts = [probe.l3, probe.l4, probe.l7]
    .filter((d) => d.outcome !== 'skipped')
    .map((d) => `${d.depth.toUpperCase()} ${d.outcome} (${d.detail})`);
  return parts.join('; ');
}
