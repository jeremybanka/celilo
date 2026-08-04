/**
 * The finding shape.
 *
 * The *shape* is copied from celilo's audit finding
 * (`apps/celilo/src/services/audit/types.ts`) — deliberately copied, never
 * imported. `DriftFinding` carries a fleet-drift vocabulary (drift, blocked,
 * module subjects) that would be wrong for a tool whose subjects are network
 * layers, and importing it would put a runtime `@celilo/*` dependency into a
 * binary whose whole point is working when nothing else does.
 *
 * `suppressedBy` is declared here and left null: the ancestry graph and the
 * suppression pass are §5.2. Rungs already emit findings, so the field has to
 * exist for them to be honest about not having run it yet.
 */

import type { DepthProbe } from './depth';

/**
 * The ladder. A rung is an ancestor of every rung after it, and a failure at
 * rung N mechanically explains failures above it.
 */
export const RUNGS = [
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
  /**
   * Context, NOT a step in the causal chain. A firewall being enabled is normal
   * and explains nothing on its own; it is what you want to know the moment a
   * port comes back filtered. It neither suppresses nor is suppressed — see the
   * ancestry graph in `ladder.ts`.
   */
  'posture',
] as const;

export type Rung = (typeof RUNGS)[number];

/**
 * - `info` — an observation worth stating that is not wrong (ICMP filtered,
 *   an indeterminate egress probe).
 * - `warn` — something an operator should know about but that is not itself
 *   breaking anything right now.
 * - `fault` — this is broken.
 */
export type Severity = 'info' | 'warn' | 'fault';

export interface Finding {
  rung: Rung;
  /** `<source>:<target>[/check:<name>]` — derived, never operator-supplied. */
  key: string;
  severity: Severity;
  title: string;
  detail?: string;
  /** The depth evidence behind the finding, where a probe produced it. */
  depths?: DepthProbe;
  remediation?: string;
  /** `true` when `remediation` is a command wellspring could run itself. */
  actionable: boolean;
  /** Set by the §5.2 suppression pass. Null means "not suppressed". */
  suppressedBy: string | null;
}

/**
 * The key grammar, `<source>:<target>[/check:<name>]`, borrowed from celilo's
 * alerting spec. Keys must be stable across runs, so every component has to be
 * something that does not change between two runs against the same state —
 * a rung name, a service name, a resolver address. Never a timestamp, never an
 * array index.
 */
export function findingKey(source: string, target: string, check?: string): string {
  const base = `${source}:${target}`;
  return check ? `${base}/check:${check}` : base;
}

/** Convenience constructor so rungs do not each re-spell the defaults. */
export function finding(
  input: Omit<Finding, 'suppressedBy' | 'actionable'> & { actionable?: boolean },
): Finding {
  return { ...input, actionable: input.actionable ?? false, suppressedBy: null };
}
