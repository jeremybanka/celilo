/**
 * §7 — the fleet rung.
 *
 * Two things carry the weight here: celilo being unreachable must never fail
 * the run (§7.3), and wellspring must never write to celilo (§7.4). The second
 * is a stated non-goal, which is exactly the kind of thing that needs a gate
 * rather than a convention — it dies the day somebody adds one convenient
 * write.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Deadline } from '../exec';
import { type Finding, finding, findingKey } from '../findings';
import { fakeRunner } from '../test-support';
import {
  ALERTS_SHOWN,
  FLEET_COMMAND,
  type FleetCache,
  describeAge,
  describeAlerts,
  endpointHost,
  fleetRung,
  fleetVerdict,
  parseAlerts,
} from './fleet';

const deps = (stdout: string, code = 0, extra: Partial<Parameters<typeof fleetRung>[1]> = {}) => ({
  // `nc` is the cheap pre-check; it must pass for the real call to happen.
  run: fakeRunner({ nc: { code: 0 }, celilo: { stdout, code } }),
  deadline: Deadline.in(10_000),
  nowMs: 1_000_000,
  ...extra,
});

const localFault: Finding = finding({
  rung: 'gateway',
  key: findingKey('gateway', '192.0.2.1', 'reachable'),
  severity: 'fault',
  title: 'gateway down',
});
const localOk: Finding = finding({
  rung: 'gateway',
  key: findingKey('gateway', '192.0.2.1', 'reachable'),
  severity: 'info',
  title: 'gateway fine',
});

describe('§7.4 — no write path exists', () => {
  const src = readFileSync(join(import.meta.dir, 'fleet.ts'), 'utf-8');

  test('exactly one celilo command is ever issued, and it is read-only', () => {
    expect([...FLEET_COMMAND]).toEqual(['alerts', 'list', '--json']);
    expect(Object.isFrozen(FLEET_COMMAND)).toBe(true);
  });

  test('the source contains no state-altering celilo subcommand', () => {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const verb of [
      'deploy',
      'module ',
      'secret',
      'ack',
      'resolve',
      'silence',
      'sweep',
      'emit',
      'events',
      'monitor',
      'system ',
    ]) {
      expect(code.includes(`'${verb}`)).toBe(false);
    }
  });

  test('every celilo invocation is built from the frozen constant', () => {
    const invocations = [...src.matchAll(/run\(\s*\[\s*'celilo'/g)];
    expect(invocations).toHaveLength(1);
    expect(src).toMatch(/'celilo',\s*'--remote',\s*endpoint,\s*\.\.\.FLEET_COMMAND/);
  });

  test('the actual run only ever spawns that command', async () => {
    const runner = fakeRunner({ nc: { code: 0 }, celilo: { stdout: '[]' } });
    await fleetRung([localOk], { run: runner, deadline: Deadline.in(10_000), nowMs: 1 });
    // The pre-check plus the one read. Nothing else, ever.
    const celiloCalls = runner.calls.filter((c) => c.includes('--remote'));
    expect(celiloCalls).toHaveLength(1);
    expect(celiloCalls[0]).toContain('alerts list --json');
    expect(celiloCalls[0]).not.toMatch(/set|add|remove|deploy|ack|resolve/);
  });
});

describe('§7.3 — unreachable is UNKNOWN, never a failure of the run', () => {
  test('no celilo, no cache: unknown, not a fault', async () => {
    const findings = await fleetRung([localOk], deps('', 127));
    // WARN: every local rung passing while the fleet is unknown is not an
    // all-clear, and reporting it at info let the headline say "No failing
    // rung" over a genuine blind spot.
    expect(findings[0]?.severity).toBe('warn');
    expect(findings[0]?.title).toContain('UNKNOWN');
    expect(findings[0]?.detail).toContain('Unknown, not green');
    expect(findings[0]?.detail).toContain('does NOT fail the run');
  });

  test('it tells you how to grant access', async () => {
    const findings = await fleetRung([localOk], deps('', 127));
    expect(findings[0]?.remediation).toContain('celilo api grant');
    expect(findings[0]?.remediation).toContain('alerts:list');
  });

  test('unreachable falls back to cache, and reports the age', async () => {
    const cache: FleetCache = {
      version: 1,
      fetchedAt: 1_000_000 - 3 * 3_600_000,
      alerts: [{ key: 'a', severity: 'critical' }],
    };
    const findings = await fleetRung([localOk], deps('', 127, { readCache: () => cache }));
    // Cached data is evidence about the PAST. It must not read as a live
    // all-clear, so reachability stays false and the verdict stays unknown.
    expect(findings[0]?.title).toContain('UNKNOWN');
    expect(findings[0]?.detail).toContain('3 hour(s) old');
  });

  test('a successful fetch writes the cache', async () => {
    let written: FleetCache | null = null;
    await fleetRung(
      [localOk],
      deps('[]', 0, {
        writeCache: (c) => {
          written = c;
        },
      }),
    );
    expect(written).toMatchObject({ version: 1, fetchedAt: 1_000_000, alerts: [] });
  });
});

describe('§7.5 — the me-or-the-fleet verdict table', () => {
  test('green locally + alerts firing = the fleet, not you', () => {
    expect(fleetVerdict(false, true, true)).toBe('fleet-not-you');
  });

  test('red locally + celilo unreachable = you, or the path', () => {
    expect(fleetVerdict(true, false, false)).toBe('you-or-the-path');
  });

  test('green locally + celilo quiet = the application, not the network', () => {
    expect(fleetVerdict(false, true, false)).toBe('application-not-network');
  });

  test('red locally + alerts firing = fix the lower rung first', () => {
    expect(fleetVerdict(true, true, true)).toBe('fix-lower-rung-first');
  });

  test('green locally + unreachable = unknown, not an all-clear', () => {
    expect(fleetVerdict(false, false, false)).toBe('unknown');
  });
});

describe('the rung in use', () => {
  test('alerts firing with a clean machine points AWAY from this machine', async () => {
    const findings = await fleetRung([localOk], deps('[{"key":"x","severity":"critical"}]'));
    expect(findings[0]?.severity).toBe('warn');
    expect(findings[0]?.title).toContain('not this machine');
    expect(findings[0]?.detail).toContain('Stop looking here');
  });

  test('with a local fault, celilo alerts do NOT become the headline', async () => {
    const findings = await fleetRung([localFault], deps('[{"key":"x"}]'));
    expect(findings[0]?.title).toContain('fix the local rung first');
    expect(findings[0]?.detail).toContain('cannot trust what you cannot reach');
    // It must not be a fault, or it would compete with the real root cause.
    expect(findings[0]?.severity).toBe('info');
  });

  test('the rung ignores its OWN finding when judging local health', async () => {
    // Otherwise a fleet finding could make itself the local failure it is
    // supposed to be interpreting.
    const priorFleet = finding({
      rung: 'fleet',
      key: findingKey('fleet', 'celilo', 'alerts'),
      severity: 'fault',
      title: 'stale',
    });
    const findings = await fleetRung([localOk, priorFleet], deps('[]'));
    expect(findings[0]?.title).toContain('celilo is quiet');
  });

  test('suppressed celilo alerts do not count as firing', async () => {
    // celilo applies its own suppression; double-counting a suppressed alert
    // would make the fleet look worse than celilo itself thinks it is.
    const findings = await fleetRung([localOk], deps('[{"key":"x","suppressed":true}]'));
    expect(findings[0]?.title).toContain('celilo is quiet');
  });
});

describe('it reports WHICH alerts, not how many', () => {
  // A count is the one thing an operator cannot act on. "celilo is reporting 2
  // alert(s)" sends them to another tool to find out which two — and the answer
  // was already fetched, counted, and thrown away.
  const REAL = [
    {
      key: 'builtin:backups/module:signal',
      severity: 'critical',
      message: 'signal: no successful backup recorded (schedule: daily)',
      suppressed: false,
    },
    {
      key: 'module:tango-nexus/check:page',
      severity: 'critical',
      message: 'https://tangonexus.com/nexus/ returned 404',
      suppressed: false,
    },
  ];

  test('each alert is named, with its severity', () => {
    const lines = describeAlerts(REAL);
    expect(lines).toEqual([
      '  [critical] signal: no successful backup recorded (schedule: daily)',
      '  [critical] https://tangonexus.com/nexus/ returned 404',
    ]);
  });

  test('an alert with no message falls back to its key rather than vanishing', () => {
    // Silence would under-report the count stated one line above it.
    expect(describeAlerts([{ key: 'builtin:disk/module:x' }])).toEqual(['  builtin:disk/module:x']);
    expect(describeAlerts([{}])).toEqual(['  an alert with no message']);
  });

  test('a long list is capped, and says how many it did not show', () => {
    const many = Array.from({ length: ALERTS_SHOWN + 3 }, (_, i) => ({ message: `alert ${i}` }));
    const lines = describeAlerts(many);
    expect(lines).toHaveLength(ALERTS_SHOWN + 1);
    expect(lines.at(-1)).toContain('…and 3 more');
  });

  test('the fleet finding carries them, so no second tool is needed', async () => {
    const findings = await fleetRung([localOk], deps(JSON.stringify(REAL)));
    expect(findings[0]?.title).toContain('2 alert(s)');
    expect(findings[0]?.detail).toContain('no successful backup recorded');
    expect(findings[0]?.detail).toContain('returned 404');
  });

  test('the count and the list describe the SAME set', async () => {
    // The title counted every alert including celilo's own suppressed ones,
    // while the verdict used only the unsuppressed — so "3 alert(s)" could sit
    // above one real problem.
    const findings = await fleetRung(
      [localOk],
      deps(JSON.stringify([...REAL, { key: 'explained', suppressed: true }])),
    );
    expect(findings[0]?.title).toContain('2 alert(s)');
    expect(findings[0]?.detail).not.toContain('explained\n');
    // The suppressed one is accounted for, not silently dropped.
    expect(findings[0]?.detail).toContain('1 other alert(s)');
  });

  test('they are listed even when a local rung must be fixed first', async () => {
    // Still not the headline — but an operator who fixes the local fault should
    // not have to re-run to find out what was waiting behind it.
    const findings = await fleetRung([localFault], deps(JSON.stringify(REAL)));
    expect(findings[0]?.title).toContain('fix the local rung first');
    expect(findings[0]?.detail).toContain('returned 404');
  });
});

describe('parsing celilo output', () => {
  test('a bare array', () => {
    expect(parseAlerts('[{"key":"a"}]')).toEqual([{ key: 'a' }]);
  });

  test('common wrapper shapes, so a wrapped list is not read as "no alerts"', () => {
    expect(parseAlerts('{"alerts":[{"key":"a"}]}')).toEqual([{ key: 'a' }]);
    expect(parseAlerts('{"data":[{"key":"b"}]}')).toEqual([{ key: 'b' }]);
  });

  test('garbage is null, not an empty list', () => {
    // Null falls back to cache; an empty list would read as an all-clear.
    expect(parseAlerts('not json')).toBeNull();
    expect(parseAlerts('{"unexpected":true}')).toBeNull();
  });

  test('age rendering', () => {
    expect(describeAge(30_000)).toContain('less than a minute');
    expect(describeAge(5 * 60_000)).toContain('5 minute');
    expect(describeAge(2 * 3_600_000)).toContain('2 hour');
    expect(describeAge(3 * 86_400_000)).toContain('3 day');
  });
});

describe('the cheap pre-check', () => {
  test('a refused ssh port means the expensive call is never made', async () => {
    // `celilo --remote` runs ssh, which sits for its own connect timeout on an
    // unreachable host. This rung is opportunistic and degrades to cache, so
    // waiting on it is the worst trade in the run.
    const runner = fakeRunner({ nc: { code: 1 }, celilo: { stdout: '[]' } });
    const findings = await fleetRung([localOk], {
      run: runner,
      deadline: Deadline.in(10_000),
      nowMs: 1,
    });
    expect(runner.calls.some((c) => c.includes('--remote'))).toBe(false);
    expect(findings[0]?.title).toContain('UNKNOWN');
  });

  test('it probes the ssh port of the endpoint HOST, not the user@host string', async () => {
    const runner = fakeRunner({ nc: { code: 1 } });
    await fleetRung([localOk], {
      run: runner,
      deadline: Deadline.in(10_000),
      nowMs: 1,
      endpoint: 'celilo-api@celilo-mgr',
    });
    expect(runner.calls[0]).toContain('celilo-mgr 22');
    expect(runner.calls[0]).not.toContain('celilo-api@');
  });

  test('a passing pre-check does NOT by itself mean celilo is healthy', async () => {
    // Transport reachability buys the right to make the real call, nothing
    // more. Concluding health from L4 is the mistake this tool exists around.
    const runner = fakeRunner({ nc: { code: 0 }, celilo: { stdout: 'not json', code: 0 } });
    const findings = await fleetRung([localOk], {
      run: runner,
      deadline: Deadline.in(10_000),
      nowMs: 1,
    });
    expect(findings[0]?.title).toContain('UNKNOWN');
  });

  test('endpointHost', () => {
    expect(endpointHost('celilo-api@celilo-mgr')).toBe('celilo-mgr');
    expect(endpointHost('celilo-mgr')).toBe('celilo-mgr');
  });
});

describe('the pre-check must not suppress a call that would work', () => {
  test('an UNRESOLVABLE endpoint still makes the real call', async () => {
    // `celilo-mgr` is an ssh_config Host alias, not a DNS name. nc cannot
    // resolve it; ssh reaches it fine. Gating on the probe reported UNKNOWN
    // over a fleet that answered — an optimisation that invented a blind spot.
    const runner = fakeRunner({
      nc: { code: 1, stderr: 'nc: getaddrinfo: nodename nor servname provided, or not known' },
      celilo: { stdout: '[]' },
    });
    const findings = await fleetRung([localOk], {
      run: runner,
      deadline: Deadline.in(10_000),
      nowMs: 1,
    });
    expect(runner.calls.some((c) => c.includes('--remote'))).toBe(true);
    expect(findings[0]?.title).toContain('quiet');
  });
});
