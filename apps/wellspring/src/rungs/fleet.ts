/**
 * The **fleet** rung — the top of the ladder, and the only one that asks
 * something other than this machine.
 *
 * celilo already runs monitors over the fleet with suppression applied, so
 * re-probing fleet endpoints from a laptop would produce worse data and more
 * code. This rung reads `alerts list --json` over celilo's existing remote API
 * and caches it.
 *
 * **The data flow is one-directional by requirement, not by omission.**
 * wellspring's findings fire precisely when the network is broken, which is
 * precisely when celilo is unreachable — a reporting path that is inert exactly
 * when it has something to report. So nothing flows back, and §7.4 gates it.
 *
 * The celilo binary is invoked as a subprocess rather than imported: §1.2
 * forbids a runtime `@celilo/*` dependency, and re-implementing the remote wire
 * protocol to avoid one would be worse than either. Its absence degrades this
 * rung to unknown, which is the correct answer — not an error.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeAtomic } from '../atomic';
import type { CommandRunner, Deadline } from '../exec';
import { type Finding, finding, findingKey } from '../findings';
import { LADDER, rootCause } from '../ladder';
import { tcpProbe } from '../probes';

const RUNG = 'fleet';

/**
 * The ONLY command wellspring ever sends to celilo.
 *
 * Frozen and read-only by construction. §7.4 asserts that nothing else is ever
 * issued — a stated non-goal needs a gate, not a convention, because the way
 * this requirement dies is somebody adding one convenient write years from now.
 */
export const FLEET_COMMAND = Object.freeze(['alerts', 'list', '--json'] as const);

/** Default remote-API endpoint. `celilo api grant` enrols the principal. */
export const DEFAULT_ENDPOINT = 'celilo-api@celilo-mgr';

/** Where the last successful fetch is kept, so a broken network still reads. */
export const CACHE_FILENAME = 'fleet-alerts.json';

/**
 * One alert as `celilo alerts list --json` reports it.
 *
 * Every field is optional because this is a foreign payload — celilo owns its
 * shape, and a missing field must degrade what this rung SAYS, never fail the
 * run. `target` used to be declared here and is gone: celilo never sent it and
 * nothing read it, so it was a field that could only ever mislead the next
 * person to write against this type.
 */
export interface FleetAlert {
  /** celilo's own alert key. Passed through untouched. */
  key?: string;
  severity?: string;
  message?: string;
  /** True when celilo has explained this alert by another one. */
  suppressed?: boolean;
}

/** At most this many alerts are listed before the rest become a count. */
export const ALERTS_SHOWN = 8;

/**
 * PURE — the alerts themselves, one per line.
 *
 * This rung used to report only how MANY alerts were firing, which is the one
 * thing an operator cannot act on: "celilo is reporting 2 alert(s)" sends them
 * to another tool to find out which two, and the answer was already in hand —
 * fetched, counted, and thrown away. celilo's `message` is written to be read
 * ("signal: no successful backup recorded (schedule: daily)"), so the whole
 * job here is to stop discarding it.
 *
 * ponytail: the message and the severity, not the escalation policy, the step,
 * or who acked it. Those are celilo's own surface to render; this is a
 * NETWORK diagnostic saying "not you, and here is where to go look".
 */
export function describeAlerts(alerts: readonly FleetAlert[]): string[] {
  const lines = alerts.slice(0, ALERTS_SHOWN).map((alert) => {
    // The key is the fallback rather than the message, because an alert with
    // neither is still worth naming — silence would under-report the count
    // stated one line above it.
    const what = alert.message?.trim() || alert.key || 'an alert with no message';
    return alert.severity ? `  [${alert.severity}] ${what}` : `  ${what}`;
  });
  const hidden = alerts.length - lines.length;
  if (hidden > 0) lines.push(`  …and ${hidden} more — \`celilo alerts list\``);
  return lines;
}

export interface FleetCache {
  version: 1;
  fetchedAt: number;
  alerts: FleetAlert[];
}

export interface FleetDeps {
  run: CommandRunner;
  deadline: Deadline;
  endpoint?: string;
  /** Injected so the rung is testable without a filesystem or a celilo. */
  readCache?: () => FleetCache | null;
  writeCache?: (cache: FleetCache) => void;
  nowMs?: number;
}

/** PURE — celilo's `alerts list --json`, defensively. Never throws. */
export function parseAlerts(stdout: string): FleetAlert[] | null {
  // celilo prefixes an audit line ("[api-audit] principal=… decision=allow").
  // It lands on stderr today, but parsing the whole of stdout would break
  // silently the day it does not — and a parse failure here degrades the rung
  // to unknown, which reads like celilo being unreachable. Start at the first
  // structural character instead.
  const start = stdout.search(/[[{]/);
  if (start === -1) return null;
  try {
    const parsed: unknown = JSON.parse(stdout.slice(start));
    if (Array.isArray(parsed)) return parsed as FleetAlert[];
    // celilo may wrap the list; accept the common shapes rather than guessing
    // one and reporting "no alerts" when there are some.
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      for (const field of ['alerts', 'findings', 'data']) {
        if (Array.isArray(record[field])) return record[field] as FleetAlert[];
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** SSH, because the remote API is a per-key forced command over it. */
export const SSH_PORT = 22;

/** How long the cheap pre-check gets. It is a LAN-or-tunnel hop or nothing. */
export const PRECHECK_TIMEOUT_MS = 1500;

/**
 * How long the real call gets, once the transport pre-check has said it is
 * worth making.
 *
 * This was 4000 on the reasoning that the rung is opportunistic and degrades to
 * cache, so waiting on it is a bad trade. The reasoning was right and the
 * number was wrong: `celilo --remote … alerts list --json` against a celilo
 * that answers perfectly well measures 4.8s, 6.7s, 4.8s — ssh plus the CLI's
 * own start-up on the far side. So the budget could never be met, and the rung
 * reported "celilo did not answer in time" permanently, over a reachable fleet.
 * A timeout shorter than the operation's floor is not a budget, it is an
 * unconditional failure with a plausible message.
 *
 * ponytail: one number, sized from that measurement with headroom. The whole
 * cost is paid only when the ssh port answered AND the operator asked for the
 * full ladder — the menu bar never runs this rung.
 */
export const FETCH_TIMEOUT_MS = 12_000;

/** PURE — the host out of a `user@host` endpoint. */
export function endpointHost(endpoint: string): string {
  const at = endpoint.lastIndexOf('@');
  return at === -1 ? endpoint : endpoint.slice(at + 1);
}

/**
 * A cheap transport probe before the expensive one.
 *
 * `celilo --remote` runs ssh, which on an unreachable host sits for its own
 * connect timeout — far longer than this rung deserves, since it is
 * opportunistic and degrades to cache. A 1.5s TCP probe of the ssh port
 * answers "is it even worth trying" for a fortieth of the cost.
 *
 * Note what this does NOT do: conclude that celilo WORKS. A successful
 * transport probe only buys the right to make the real call — concluding
 * health from L4 is the mistake this whole tool exists to prevent. Concluding
 * *unreachability* from a refused transport is sound, and the finding says
 * unknown either way.
 */
export async function celiloLooksReachable(deps: FleetDeps): Promise<boolean> {
  const host = endpointHost(deps.endpoint ?? DEFAULT_ENDPOINT);
  const probe = await tcpProbe(deps.run, host, SSH_PORT, deps.deadline.clamp(PRECHECK_TIMEOUT_MS));
  // `ok` proceeds, obviously. So does `skipped` — which is what an unresolvable
  // name produces, and ssh resolves names its own way (ssh_config aliases). The
  // operator's endpoint is exactly that: `celilo-mgr` is not in DNS at all, and
  // gating on the probe made this rung report UNKNOWN over a fleet that
  // answered fine. Only a real transport FAILURE skips the call.
  return probe.outcome !== 'fail';
}

/**
 * Fetch opportunistically. Any failure — no celilo binary, no network, no
 * grant, unparseable output — yields null, and the caller falls back to cache.
 */
export async function fetchAlerts(deps: FleetDeps): Promise<FleetAlert[] | null> {
  if (!(await celiloLooksReachable(deps))) return null;
  const endpoint = deps.endpoint ?? DEFAULT_ENDPOINT;
  const result = await deps.run(
    ['celilo', '--remote', endpoint, ...FLEET_COMMAND],
    deps.deadline.clamp(FETCH_TIMEOUT_MS),
  );
  if (result.code !== 0) return null;
  return parseAlerts(result.stdout);
}

/** PURE — how old the cache is, rendered for a human. */
export function describeAge(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return 'less than a minute old';
  if (minutes < 60) return `${minutes} minute(s) old`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour(s) old`;
  return `${Math.floor(hours / 24)} day(s) old`;
}

/**
 * §7.5 — the me-or-the-fleet verdict.
 *
 * This is the discriminator the operator actually lacks: when something is
 * broken, is it this machine, the path, or the fleet? Every other rung answers
 * about the machine; only this one can say "not you".
 */
export type FleetVerdict =
  | 'fleet-not-you'
  | 'you-or-the-path'
  | 'application-not-network'
  | 'fix-lower-rung-first'
  | 'unknown';

/** PURE — the verdict table from design.md. */
export function fleetVerdict(
  localFailure: boolean,
  reachable: boolean,
  alertsFiring: boolean,
): FleetVerdict {
  if (!reachable) {
    // Cannot see the fleet. If something local is failing, that is the lead;
    // if nothing is, we simply do not know.
    return localFailure ? 'you-or-the-path' : 'unknown';
  }
  if (localFailure) return 'fix-lower-rung-first';
  return alertsFiring ? 'fleet-not-you' : 'application-not-network';
}

/**
 * The rung. Takes the findings from every rung below it, because its whole
 * job is to interpret them against what celilo sees.
 */
export async function fleetRung(
  belowFindings: readonly Finding[],
  deps: FleetDeps,
): Promise<Finding[]> {
  const now = deps.nowMs ?? Date.now();
  const fresh = await fetchAlerts(deps);

  let alerts: FleetAlert[] | null = fresh;
  let fetchedAt = now;
  let fromCache = false;

  if (fresh === null) {
    const cached = deps.readCache?.() ?? null;
    if (cached) {
      alerts = cached.alerts;
      fetchedAt = cached.fetchedAt;
      fromCache = true;
    }
  } else {
    deps.writeCache?.({ version: 1, fetchedAt: now, alerts: fresh });
  }

  // "Reachable" means this run got fresh data. Cached data is evidence about
  // the past, and saying otherwise would let a week-old cache read as a live
  // all-clear.
  const reachable = fresh !== null;
  // The alerts celilo is NOT already explaining by another one. Counted and
  // listed from the same array, so the number in the title and the lines
  // beneath it can never describe different sets — the title used to count
  // every alert including the suppressed ones while the verdict used only
  // these, so "reporting 5 alert(s)" could sit above two real problems.
  const live = (alerts ?? []).filter((a) => a.suppressed !== true);
  const firing = live.length > 0;
  const suppressedNote =
    (alerts ?? []).length > live.length
      ? ` celilo is also explaining ${(alerts ?? []).length - live.length} other alert(s) by these.`
      : '';

  // The lowest failing rung BELOW the fleet — the fleet rung must not treat
  // its own finding as the local failure it is interpreting.
  const localRoot = rootCause(belowFindings.filter((f) => f.rung !== RUNG));
  const verdict = fleetVerdict(localRoot !== null, reachable, firing);

  const key = findingKey(RUNG, 'celilo', 'alerts');
  const age = fromCache ? ` Cached data, ${describeAge(now - fetchedAt)}.` : '';

  switch (verdict) {
    case 'fleet-not-you':
      return [
        finding({
          rung: RUNG,
          key,
          severity: 'warn',
          title: `Every local rung passes and celilo is reporting ${live.length} alert(s) — the problem is the fleet, not this machine`,
          detail: [
            `Nothing on this machine is failing, and celilo's own monitors are firing.${age}${suppressedNote}`,
            ...describeAlerts(live),
            'Stop looking here — these are on the fleet.',
          ].join('\n'),
        }),
      ];
    case 'application-not-network':
      return [
        finding({
          rung: RUNG,
          key,
          severity: 'info',
          title: 'Local rungs pass and celilo is quiet',
          detail: `The network and the fleet both look healthy.${age} If something is still broken, it is the application, not the network.`,
        }),
      ];
    case 'fix-lower-rung-first':
      return [
        finding({
          rung: RUNG,
          key,
          severity: 'info',
          title: 'celilo has alerts firing, but fix the local rung first',
          detail: [
            `${localRoot?.rung} is failing on this machine, so what celilo reports cannot be trusted from here — you cannot trust what you cannot reach.${age} Fix "${localRoot?.title}" first, then re-run.`,
            'What celilo was reporting, for when you get back to it:',
            ...describeAlerts(live),
          ].join('\n'),
        }),
      ];
    case 'you-or-the-path':
      return [
        finding({
          rung: RUNG,
          key,
          severity: 'info',
          title: 'celilo is unreachable, and a local rung is failing',
          detail: `The fleet rung is UNKNOWN — not failing.${age} With ${localRoot?.rung} failing locally, that is the thing to fix; celilo being unreachable is very likely a consequence of it.`,
        }),
      ];
    default:
      return [
        finding({
          rung: RUNG,
          key,
          // WARN, not info. Every local rung passing while the fleet is
          // unknown is not an all-clear — it is an all-clear about the half of
          // the picture this machine can see. Reporting it at info let the
          // headline say "No failing rung" over a genuine blind spot.
          severity: 'warn',
          title: 'Fleet health is UNKNOWN — celilo did not answer in time',
          detail: `No local rung is failing, and celilo did not answer within this rung's short budget, so this run cannot say anything about the fleet.${age || ' No cached data either.'} Unknown, not green — and note that a SLOW celilo produces this too, not only an unreachable one. This does NOT fail the run.`,
          remediation: `celilo api grant wellspring --key <pubkey> --can alerts:list   # run on celilo-mgr, then: celilo --remote ${deps.endpoint ?? DEFAULT_ENDPOINT} alerts list --json`,
        }),
      ];
  }
}

/** I/O — the on-disk cache, beside the findings store. Never throws. */
export function cachePath(storePath: string): string {
  return join(dirname(storePath), CACHE_FILENAME);
}

export function readCacheFile(path: string): FleetCache | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as FleetCache;
    return parsed.version === 1 && Array.isArray(parsed.alerts) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCacheFile(path: string, cache: FleetCache): void {
  // A cache that cannot be written degrades the NEXT run's fleet rung to
  // unknown. It never fails this one, so the result is deliberately ignored.
  writeAtomic(path, `${JSON.stringify(cache, null, 2)}\n`);
}

/** The rung's position, exported so the report can assert it is last. */
export const FLEET_RUNG_INDEX = LADDER.indexOf(RUNG);
