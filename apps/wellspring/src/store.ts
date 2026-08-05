/**
 * §5.5 — the local alert store.
 *
 * Keeps `ack`, `silence` and `resolve` distinct, per celilo's alerting
 * semantics, because collapsing them loses the operator's actual intent:
 *
 * - **ack** — "I have seen this and I am dealing with it." Stops it leading the
 *   report; does NOT stop it being a fault.
 * - **silence** — "do not tell me about this until <when>." Time-bounded on
 *   purpose: an unbounded silence is how a real fault disappears forever.
 * - **resolve** — "this is fixed." If it recurs it comes back as new, with a
 *   fresh `firstSeen`, so the grace window applies again.
 *
 * It also carries `firstSeen`, which is what makes §5.4's grace window possible
 * at all — the only piece of history wellspring keeps, and the reason it can be
 * a file rather than a database.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeAtomic } from './atomic';

export interface StoredFinding {
  /** Epoch ms when this key was first observed in a run that still shows it. */
  firstSeen: number;
  /** Epoch ms of the most recent run that observed it. */
  lastSeen: number;
  acknowledgedAt?: number;
  /** Epoch ms until which this key is silenced. Always bounded. */
  silencedUntil?: number;
  resolvedAt?: number;
}

export interface Store {
  version: 1;
  findings: Record<string, StoredFinding>;
  /**
   * When the FULL ladder last completed, epoch ms.
   *
   * Persisted because the icon's `clear` state means "the expensive rungs were
   * checked recently", and a quick tick cannot know that from its own run.
   */
  lastFullRunAt?: number;
}

const EMPTY: Store = { version: 1, findings: {} };

/**
 * Where every persistent file lives — the undo stack and the fleet cache are
 * both resolved from this one's directory.
 *
 * `WELLSPRING_STATE_DIR` overrides it, and the reason is not convenience: the
 * test suite was writing the OPERATOR'S REAL STORE. `runReport` calls
 * `saveStore()` unconditionally, so every test that evaluated a fixture machine
 * folded that fixture's findings into `~/.local/state/wellspring/findings.json`
 * — `gateway:192.0.2.1/check:l2` and friends, TEST-NET-1 addresses that exist
 * nowhere but in `test-fixtures/`, were sitting in the real store. Harmless
 * looking, and it means a fault's grace window could be started by a unit test.
 *
 * `src/test-setup.ts` (preloaded by `bunfig.toml`) points this at a temp
 * directory for the whole suite, so no test has to remember to.
 */
export function defaultStorePath(): string {
  const override = process.env.WELLSPRING_STATE_DIR;
  const dir =
    override && override.length > 0 ? override : join(homedir(), '.local', 'state', 'wellspring');
  return join(dir, 'findings.json');
}

/** I/O — never throws. An unreadable or corrupt store is an empty one. */
export function loadStore(path: string = defaultStorePath()): Store {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Store;
    if (parsed.version !== 1 || typeof parsed.findings !== 'object') return { ...EMPTY };
    return parsed;
  } catch {
    // No store yet, or one written by a version that shaped it differently.
    // Losing history degrades the grace window; it never breaks a run.
    return { ...EMPTY };
  }
}

/**
 * I/O — best effort. A store that cannot be written must not fail the run.
 *
 * Atomic (§5.2), because the menu bar's per-minute tick and an interactive run
 * write this path with no coordination. A torn store reads as an EMPTY one —
 * see `loadStore` — so the grace window would silently restart from zero.
 */
export function saveStore(store: Store, path: string = defaultStorePath()): boolean {
  return writeAtomic(path, `${JSON.stringify(store, null, 2)}\n`);
}

/**
 * PURE — fold this run's keys into the store.
 *
 * A key absent from this run keeps its record (so a flapping fault does not
 * reset its `firstSeen` every time it blinks) but is not touched. A key that
 * was resolved and has come back gets a fresh `firstSeen`, so the grace window
 * applies to the recurrence rather than to the original sighting.
 */
export function observe(store: Store, keys: readonly string[], nowMs: number): Store {
  const findings: Record<string, StoredFinding> = { ...store.findings };
  for (const key of keys) {
    const prior = findings[key];
    if (!prior || prior.resolvedAt !== undefined) {
      findings[key] = { firstSeen: nowMs, lastSeen: nowMs };
      continue;
    }
    findings[key] = { ...prior, lastSeen: nowMs };
  }
  // `...store`, not a fresh object: rebuilding it drops every field these
  // functions do not know about. That erased `lastFullRunAt` on every quick
  // tick, which would have pinned the icon to `partial` forever — a data loss
  // with no error, visible only as an icon that never went clear.
  return { ...store, findings };
}

/** PURE — record that a full ladder completed. */
export function markFullRun(store: Store, nowMs: number): Store {
  return { ...store, lastFullRunAt: nowMs };
}

/** PURE — is this key currently silenced? */
export function isSilenced(store: Store, key: string, nowMs: number): boolean {
  const until = store.findings[key]?.silencedUntil;
  return until !== undefined && until > nowMs;
}

/** PURE — has the operator acknowledged this key? */
export function isAcknowledged(store: Store, key: string): boolean {
  return store.findings[key]?.acknowledgedAt !== undefined;
}

/** PURE — "I have seen it." Does not stop it being a fault. */
export function acknowledge(store: Store, key: string, nowMs: number): Store {
  const prior = store.findings[key] ?? { firstSeen: nowMs, lastSeen: nowMs };
  return {
    ...store,
    findings: { ...store.findings, [key]: { ...prior, acknowledgedAt: nowMs } },
  };
}

/**
 * PURE — "do not tell me until then." Bounded by requirement: an unbounded
 * silence is indistinguishable from deleting the check.
 */
export function silence(store: Store, key: string, untilMs: number, nowMs: number): Store {
  const prior = store.findings[key] ?? { firstSeen: nowMs, lastSeen: nowMs };
  return {
    ...store,
    findings: { ...store.findings, [key]: { ...prior, silencedUntil: untilMs } },
  };
}

/** PURE — "this is fixed." A recurrence returns as new. */
export function resolve(store: Store, key: string, nowMs: number): Store {
  const prior = store.findings[key] ?? { firstSeen: nowMs, lastSeen: nowMs };
  return {
    ...store,
    findings: { ...store.findings, [key]: { ...prior, resolvedAt: nowMs } },
  };
}
