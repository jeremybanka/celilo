/**
 * The ladder, and the suppression pass over it.
 *
 * A failing rung mechanically explains failures above it. Presenting thirty
 * facts and leaving the operator to infer the causal order is the failure mode
 * of every existing tool in this space, so wellspring does the inference.
 *
 * The mechanism is lifted from celilo's `alerting` spec, substituting a network
 * topology for a deployment one. Two properties are inherited deliberately:
 *
 * - **Suppressed findings stay visible and name their suppressor.** Better than
 *   hiding them: the operator sees the one thing to fix *and* the full extent of
 *   what it accounts for, which is how you build confidence the diagnosis is
 *   right rather than just terse.
 * - **A grace window before a finding is actionable.** A laptop's posture flaps
 *   constantly — Wi-Fi roams, DHCP renews, tunnels re-handshake. Without it, an
 *   ambient view is unreadable.
 */

import type { Finding, Rung } from './findings';

/**
 * The causal chain. Each rung is an ancestor of every rung after it, so a
 * failure anywhere in the chain explains everything downstream of it.
 *
 * `posture` is deliberately absent: the local firewall explains a filtered port
 * but is not a step traffic passes through, and making it an ancestor would let
 * "the firewall is on" — which is the normal state — suppress the ladder.
 */
export const LADDER: readonly Rung[] = [
  'link',
  'address',
  'gateway',
  'overlay',
  'resolver',
  'resolution',
  'transit',
  'captive',
  'app',
  'fleet',
];

/** PURE — rungs that `rung` depends on, nearest ancestor first. */
export function ancestorsOf(rung: Rung): Rung[] {
  const index = LADDER.indexOf(rung);
  if (index <= 0) return [];
  return LADDER.slice(0, index).reverse();
}

/** PURE — is `candidate` an ancestor of `rung` in the causal chain? */
export function isAncestor(candidate: Rung, rung: Rung): boolean {
  const a = LADDER.indexOf(candidate);
  const b = LADDER.indexOf(rung);
  return a !== -1 && b !== -1 && a < b;
}

/**
 * §5.2 — the suppression pass.
 *
 * A finding is suppressed when a **fault** is firing on a rung below it. The
 * suppressor named is the *lowest* failing rung, because that is the one to
 * fix: naming the nearest one would send the operator to a symptom.
 *
 * Suppressed findings are returned, not dropped. `suppressedBy` carries the key
 * of the finding that accounts for them.
 */
export function applySuppression(findings: readonly Finding[]): Finding[] {
  // The lowest rung with a fault. Everything above it is explained by it.
  let root: Finding | undefined;
  let rootIndex = Number.POSITIVE_INFINITY;
  for (const f of findings) {
    if (f.severity !== 'fault') continue;
    const index = LADDER.indexOf(f.rung);
    if (index === -1) continue; // posture and anything else off-chain
    if (index < rootIndex) {
      root = f;
      rootIndex = index;
    }
  }

  if (!root) return findings.map((f) => ({ ...f, suppressedBy: null }));

  return findings.map((f) => {
    const index = LADDER.indexOf(f.rung);
    // Off-chain rungs are never suppressed — they explain, they are not
    // explained. Nor is the root itself, nor anything at or below it.
    if (index === -1 || index <= rootIndex) return { ...f, suppressedBy: null };
    // Healthy findings above a failure are not suppressed either: "transit
    // works" while the gateway is down is surprising and worth seeing, not
    // noise to hide.
    if (f.severity !== 'fault') return { ...f, suppressedBy: null };
    return { ...f, suppressedBy: root.key };
  });
}

/**
 * §5.2 — the one thing to fix.
 *
 * The lowest-rung fault, or null when nothing is failing. Everything the report
 * leads with derives from this.
 */
export function rootCause(findings: readonly Finding[]): Finding | null {
  let root: Finding | null = null;
  let rootIndex = Number.POSITIVE_INFINITY;
  for (const f of findings) {
    if (f.severity !== 'fault') continue;
    const index = LADDER.indexOf(f.rung);
    if (index !== -1 && index < rootIndex) {
      root = f;
      rootIndex = index;
    }
  }
  return root;
}

/**
 * §5.4 — the grace window.
 *
 * A finding is *actionable* only once it has been observed continuously for
 * this long. Below it, the machine may simply be mid-roam or mid-renew, and
 * reporting that as a fault trains the operator to ignore the tool.
 *
 * `firstSeen` comes from the local store; a finding with no history is treated
 * as new, which is correct — it has been observed for zero seconds.
 */
export const GRACE_WINDOW_MS = 30_000;

export function isActionable(
  finding: Finding,
  firstSeenMs: number | undefined,
  nowMs: number,
  graceMs: number = GRACE_WINDOW_MS,
): boolean {
  if (finding.severity !== 'fault') return false;
  if (finding.suppressedBy !== null) return false;
  if (firstSeenMs === undefined) return false;
  return nowMs - firstSeenMs >= graceMs;
}
