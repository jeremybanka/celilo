/**
 * Tool implementations for the celilo MCP server.
 *
 * Two surfaces (see ce-24n):
 *   1. e2e run orchestration — start a detached `cele2e run`, read its
 *      structured lifecycle off the event bus (never scrape the 50MB
 *      ANSI stream), and stop/release when done.
 *   2. environment introspection — one call reporting the state that
 *      caused three of the six byoi e2e root causes (unbaked mgmt image,
 *      dev-vs-published CLI mismatch, undersized Docker VM).
 *
 * Everything is done by orchestrating the `cele2e` CLI as a subprocess
 * and reading the public @celilo/event-bus — no coupling to e2e internals.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { type Bus, type BusEvent, defineEvents, openBus } from '@celilo/event-bus';

const NO_SCHEMAS = defineEvents({});

/**
 * Shared context. Resolved once at startup; `busPath`/`e2ePkgDir` are
 * injectable so tests can point at a temp bus and a fake package dir.
 */
export interface ToolContext {
  /** Event-bus SQLite DB path (EVENT_BUS_DB). Emissions land here; we read from here. */
  busPath: string;
  /** The @celilo/e2e package dir — holds src/cli/index.ts (the cele2e entry) and netapps/. */
  e2ePkgDir: string;
  /** Default cwd for `cele2e run` (test discovery is cwd-relative). */
  defaultCwd: string;
}

/**
 * Resolve the event-bus DB path, mirroring @celilo/e2e's resolveBusPath()
 * (kept as a tiny copy to avoid coupling to an e2e internal export).
 * Unlike e2e we do NOT return null when the dir is missing — this server
 * owns orchestration, so we create the celilo data dir and force a usable
 * path so emitted events have somewhere to land.
 */
export function resolveBusPath(): string {
  if (process.env.EVENT_BUS_DB) return process.env.EVENT_BUS_DB;
  let dataDir: string;
  if (process.env.CELILO_DATA_DIR) {
    dataDir = process.env.CELILO_DATA_DIR;
  } else if (process.env.ENVIRONMENT === 'dev') {
    dataDir = join(process.cwd(), 'celilo-data');
  } else if (process.platform === 'darwin') {
    dataDir = join(homedir(), 'Library', 'Application Support', 'celilo');
  } else {
    dataDir = '/var/lib/celilo';
  }
  return join(dataDir, 'events.db');
}

export function resolveContext(): ToolContext {
  const busPath = resolveBusPath();
  mkdirSync(dirname(busPath), { recursive: true });
  // mcp-server lives at packages/mcp-server; e2e is a sibling at packages/e2e.
  const e2ePkgDir = process.env.CELE2E_PKG_DIR ?? resolve(import.meta.dir, '..', '..', 'e2e');
  return { busPath, e2ePkgDir, defaultCwd: process.cwd() };
}

// --- subprocess helper --------------------------------------------------

interface ShResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
}

function sh(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): ShResult {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    timeout: opts.timeoutMs ?? 15_000,
    env: opts.env ?? process.env,
    encoding: 'utf-8',
  });
  return {
    ok: r.status === 0,
    stdout: (r.stdout ?? '').trim(),
    stderr: (r.stderr ?? '').trim(),
    code: r.status,
  };
}

/** Run the cele2e CLI (`bun <e2e>/src/cli/index.ts <args>`) synchronously. */
function cele2e(
  ctx: ToolContext,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number } = {},
): ShResult {
  const entry = join(ctx.e2ePkgDir, 'src', 'cli', 'index.ts');
  return sh('bun', [entry, ...args], {
    cwd: opts.cwd ?? ctx.defaultCwd,
    timeoutMs: opts.timeoutMs,
    env: { ...process.env, EVENT_BUS_DB: ctx.busPath },
  });
}

// --- bus reads ----------------------------------------------------------

interface RunCompletedPayload {
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  resultsDir: string;
}
interface RunFailedPayload {
  error: string;
  durationMs: number;
}
interface RunStartedPayload {
  scenario: string;
  testNames: string[];
  startedAt: number;
}
interface TestCompletedPayload {
  name: string;
  status: 'pass' | 'fail' | 'suspicious';
  durationMs: number;
  error?: string;
  logDir: string;
}

interface RunEvents {
  started?: RunStartedPayload;
  completed?: RunCompletedPayload;
  failed?: RunFailedPayload;
  tests: TestCompletedPayload[];
  lastTestStarted?: string;
}

function readRunEvents(busPath: string, runId: string): RunEvents {
  const bus: Bus = openBus({ dbPath: busPath, events: NO_SCHEMAS });
  try {
    const one = <T>(type: string): T | undefined => {
      const e = bus.recentEvents({ type, limit: 1 });
      return e.length ? ((e[0] as BusEvent).payload as T) : undefined;
    };
    const many = <T>(type: string): T[] =>
      bus.recentEvents({ type, limit: 200 }).map((e) => (e as BusEvent).payload as T);

    return {
      started: one<RunStartedPayload>(`e2e.run.started.${runId}`),
      completed: one<RunCompletedPayload>(`e2e.run.completed.${runId}`),
      failed: one<RunFailedPayload>(`e2e.run.failed.${runId}`),
      tests: many<TestCompletedPayload>(`e2e.test.completed.${runId}`),
      lastTestStarted: one<{ name: string }>(`e2e.test.started.${runId}`)?.name,
    };
  } finally {
    bus.close();
  }
}

// --- tools --------------------------------------------------------------

export interface StartRunArgs {
  /** Test name or module path. Omit with a full-suite flag (--all etc.). */
  test?: string;
  /** Extra cele2e flags, e.g. ["--keep"], ["--all"], ["--published"]. */
  flags?: string[];
  /** cwd for test discovery. Defaults to the server's cwd (the infra repo root). */
  cwd?: string;
}

/**
 * Start a detached `cele2e run` and return its runId immediately.
 * Pre-checks the run-lock so we don't spawn a run that would just
 * exit(3); the caller polls run_status / run_result off the bus.
 */
export function startRun(ctx: ToolContext, args: StartRunArgs): unknown {
  const status = cele2e(ctx, ['status', '--json'], { timeoutMs: 10_000 });
  // `cele2e status --json` exits 0 (free) / 3 (busy); both print JSON.
  let lock: { free: boolean; holder: unknown } | null = null;
  try {
    lock = JSON.parse(status.stdout);
  } catch {
    /* fall through — status unavailable, attempt the run anyway */
  }
  if (lock && !lock.free) {
    return { started: false, reason: 'busy', holder: lock.holder };
  }

  const runArgs = [...(args.test ? [args.test] : []), ...(args.flags ?? [])];
  const runId = crypto.randomUUID();
  const logDir = join(dirname(ctx.busPath), 'mcp-runs');
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, `${runId}.log`);
  const fd = openSync(logFile, 'a');

  const entry = join(ctx.e2ePkgDir, 'src', 'cli', 'index.ts');
  const child = spawn('bun', [entry, 'run', ...runArgs], {
    cwd: args.cwd ?? ctx.defaultCwd,
    env: { ...process.env, CELE2E_RUN_ID: runId, EVENT_BUS_DB: ctx.busPath },
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  child.unref();

  return {
    started: true,
    runId,
    pid: child.pid,
    command: `cele2e run ${runArgs.join(' ')}`.trim(),
    logFile,
    hint: `poll run_status/run_result with runId=${runId}`,
  };
}

/** Lightweight snapshot: where is this run right now? */
export function runStatus(ctx: ToolContext, runId: string): unknown {
  const ev = readRunEvents(ctx.busPath, runId);
  if (ev.completed) {
    return { runId, status: 'completed', ...ev.completed };
  }
  if (ev.failed) {
    return { runId, status: 'failed', error: ev.failed.error, durationMs: ev.failed.durationMs };
  }
  if (ev.started) {
    return {
      runId,
      status: 'running',
      scenario: ev.started.scenario,
      testsTotal: ev.started.testNames.length,
      testsCompleted: ev.tests.length,
      passed: ev.tests.filter((t) => t.status === 'pass').length,
      failed: ev.tests.filter((t) => t.status === 'fail').length,
      currentTest: ev.lastTestStarted,
    };
  }
  return {
    runId,
    status: 'unknown',
    note: 'no e2e.run.started event for this runId yet — the run may not have started, exited before starting (busy lock), or the bus path differs',
  };
}

/** Final structured payload + failure stage (see ce-24n). */
export function runResult(ctx: ToolContext, runId: string): unknown {
  const ev = readRunEvents(ctx.busPath, runId);
  const failingTests = ev.tests
    .filter((t) => t.status === 'fail')
    .map((t) => ({ name: t.name, error: t.error, logDir: t.logDir }));

  if (ev.completed) {
    return {
      runId,
      status: ev.completed.failed > 0 ? 'completed-with-failures' : 'passed',
      total: ev.completed.total,
      passed: ev.completed.passed,
      failed: ev.completed.failed,
      durationMs: ev.completed.durationMs,
      resultsDir: ev.completed.resultsDir,
      failingTests,
    };
  }
  if (ev.failed) {
    return {
      runId,
      status: 'failed',
      error: ev.failed.error,
      durationMs: ev.failed.durationMs,
      // The suite died before completing; the last failing test (if any) is the stage.
      failingStage: failingTests.at(-1) ?? null,
      failingTests,
    };
  }
  return {
    runId,
    status: ev.started ? 'running' : 'unknown',
    note: 'run has not completed yet — poll again',
  };
}

/** Tear down the network (also releases the lock), or just release the lock. */
export function stopRun(ctx: ToolContext, opts: { teardown?: boolean } = {}): unknown {
  if (opts.teardown === false) {
    const r = cele2e(ctx, ['release'], { timeoutMs: 20_000 });
    return { action: 'release', ok: r.ok, output: r.stdout || r.stderr };
  }
  const r = cele2e(ctx, ['down'], { timeoutMs: 120_000 });
  return {
    action: 'down',
    ok: r.ok,
    output: (r.stdout || r.stderr).split('\n').slice(-15).join('\n'),
  };
}

// --- env_check ----------------------------------------------------------

function dockerInfo(): unknown {
  const r = sh('docker', ['info', '--format', '{{json .}}'], { timeoutMs: 15_000 });
  if (!r.ok) return { available: false, error: r.stderr || 'docker info failed' };
  try {
    const info = JSON.parse(r.stdout) as {
      ServerVersion?: string;
      NCPU?: number;
      MemTotal?: number;
    };
    return {
      available: true,
      serverVersion: info.ServerVersion,
      ncpu: info.NCPU,
      memTotalBytes: info.MemTotal,
      memTotalGiB: info.MemTotal ? Math.round((info.MemTotal / 1024 ** 3) * 10) / 10 : undefined,
    };
  } catch {
    return { available: false, error: 'could not parse docker info' };
  }
}

function sharedInfra(): unknown {
  const r = sh(
    'docker',
    ['ps', '--filter', 'name=celilo-e2e-shared', '--format', '{{.Names}}\t{{.Status}}'],
    {
      timeoutMs: 10_000,
    },
  );
  if (!r.ok) return { available: false, error: r.stderr || 'docker ps failed' };
  const rows = r.stdout
    ? r.stdout.split('\n').map((l) => {
        const [name, ...rest] = l.split('\t');
        return { name, status: rest.join('\t') };
      })
    : [];
  return {
    available: true,
    running: rows,
    count: rows.length,
    healthy: rows.length > 0 && rows.every((c) => c.status.startsWith('Up')),
  };
}

function managementImage(): { present: boolean; celiloVersion: string | null; error?: string } {
  const inspect = sh(
    'docker',
    ['image', 'inspect', 'celilo-e2e/management:latest', '--format', '{{.Id}}'],
    {
      timeoutMs: 10_000,
    },
  );
  if (!inspect.ok) return { present: false, celiloVersion: null };
  // Read the baked CLI version — the exact "dev-vs-published mismatch" signal.
  const v = sh(
    'docker',
    [
      'run',
      '--rm',
      '--entrypoint',
      'sh',
      'celilo-e2e/management:latest',
      '-c',
      'celilo --version 2>/dev/null || celilo version 2>/dev/null',
    ],
    { timeoutMs: 20_000 },
  );
  return {
    present: true,
    celiloVersion: v.ok && v.stdout ? (v.stdout.split('\n').pop() ?? '').trim() : null,
  };
}

function publishedCliVersion(): string | null {
  const r = sh('npm', ['view', '@celilo/cli', 'version'], { timeoutMs: 15_000 });
  return r.ok && r.stdout ? r.stdout.trim() : null;
}

function netappsPresent(e2ePkgDir: string): unknown {
  const dir = join(e2ePkgDir, 'netapps');
  if (!existsSync(dir)) return { dir, present: false, count: 0, names: [] };
  const names = readdirSync(dir).filter((f) => f.endsWith('.netapp'));
  return { dir, present: names.length > 0, count: names.length, names };
}

function npmConsumerStaging(cwd: string): unknown {
  const pkg = join(cwd, 'node_modules', '@celilo', 'e2e');
  if (!existsSync(pkg)) return { path: pkg, present: false };
  const staged = ['netapps', 'docker', 'config'].filter((d) => existsSync(join(pkg, d)));
  return { path: pkg, present: true, stagedDirs: staged };
}

/**
 * One-call environment report. Every section is best-effort and isolated:
 * a missing docker / offline npm degrades that section to null/error rather
 * than failing the whole call.
 */
export function envCheck(
  ctx: ToolContext,
  opts: { cwd?: string; skipDeep?: boolean } = {},
): unknown {
  const cwd = opts.cwd ?? ctx.defaultCwd;
  const runLock = (() => {
    const r = cele2e(ctx, ['status', '--json'], { timeoutMs: 10_000 });
    try {
      return JSON.parse(r.stdout);
    } catch {
      return { available: false, error: r.stderr || 'cele2e status failed' };
    }
  })();

  // `skipDeep` skips the ~seconds-long docker-run version probe + npm lookup.
  const mgmt = opts.skipDeep ? { present: null, celiloVersion: null } : managementImage();
  const published = opts.skipDeep ? null : publishedCliVersion();
  const cliVersionMatch = mgmt.celiloVersion && published ? mgmt.celiloVersion === published : null;

  return {
    busPath: ctx.busPath,
    e2ePkgDir: ctx.e2ePkgDir,
    runLock,
    docker: dockerInfo(),
    sharedInfra: sharedInfra(),
    managementImage: mgmt,
    publishedCliVersion: published,
    cliVersionMatch,
    netapps: netappsPresent(ctx.e2ePkgDir),
    npmConsumerStaging: npmConsumerStaging(cwd),
  };
}
