/**
 * cele2e run-lock — cross-platform mutual exclusion for the shared e2e infra.
 *
 * cele2e is a single shared resource: the shared infra is one global compose
 * project (celilo-e2e-shared) and start-of-run cleanup tears down every
 * celilo-e2e-* container regardless of who started it. So two actors at once
 * (two Claude sessions, or a session + an operator at the terminal) clobber
 * each other. This lock serializes runs across processes — no external tools,
 * identical on macOS and Linux.
 *
 * Design (Forgejo #243):
 *  - Acquire via fs.openSync(path, 'wx') — POSIX-atomic exclusive create,
 *    same behavior on mac+linux. The lockfile lives at a MACHINE-GLOBAL path
 *    (~/.cache/celilo-e2e/run.lock), NOT under any repo/worktree, because the
 *    Docker infra is global regardless of which checkout started it.
 *  - Fail fast on contention with a message naming the holder. Sessions poll
 *    `cele2e status` and decide for themselves whether to wait (no --wait).
 *  - Staleness: on the SAME host, PID-liveness is authoritative (process.kill
 *    (pid, 0)); a dead holder PID → reclaim. Cross-host we can't check the PID,
 *    so fall back to a heartbeat TTL (beatAt older than STALE_TTL_MS).
 *  - A `kept` lock (left by `--keep` / `up`) is NEVER auto-reclaimed — it
 *    guards a stack that outlives the process and is cleared only by
 *    `cele2e release` / `cele2e down`. This enforces the honor-system rule.
 */

import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';

const STALE_TTL_MS = 90_000;
const HEARTBEAT_MS = 30_000;

/**
 * Machine-global lock path — NOT under any repo/worktree, because the Docker
 * infra is global regardless of which checkout started it. Overridable via
 * CELILO_E2E_LOCK_PATH (used by tests; also a handy operator escape hatch).
 */
export function lockPath(): string {
  return process.env.CELILO_E2E_LOCK_PATH || join(homedir(), '.cache', 'celilo-e2e', 'run.lock');
}

export interface LockHolder {
  pid: number;
  hostname: string;
  session: string;
  test: string;
  runId: string;
  startedAt: string;
  beatAt: number;
  state: 'running' | 'kept';
}

interface Held {
  keepOnRelease: boolean;
  heartbeat: ReturnType<typeof setInterval> | null;
  released: boolean;
}

/** Set once this process owns the lock; null otherwise. */
let held: Held | null = null;

export class E2eBusyError extends Error {
  constructor(public holder: LockHolder) {
    super(formatBusy(holder));
    this.name = 'E2eBusyError';
  }
}

/** Human label for who's running, e.g. "e2e busy: <session> running <test>, started 3m ago (pid 1234)". */
export function formatBusy(h: LockHolder): string {
  const age = ageString(Date.parse(h.startedAt));
  const verb = h.state === 'kept' ? 'holds a kept stack from' : 'running';
  const what =
    h.state === 'kept'
      ? '(run `cele2e release` to free it)'
      : `${h.test}, started ${age} ago (pid ${h.pid})`;
  return `e2e busy: ${h.session} ${verb} ${what}`;
}

function ageString(since: number): string {
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
}

/** Branch + worktree path so a holder maps back to a specific session/thread. */
function deriveSession(): string {
  if (process.env.CELILO_E2E_SESSION) return process.env.CELILO_E2E_SESSION;
  const cwd = process.cwd();
  const git = (args: string[]): string => {
    try {
      return execFileSync('git', args, {
        cwd,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return '';
    }
  };
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const top = git(['rev-parse', '--show-toplevel']);
  const base = top ? basename(top) : basename(cwd);
  if (branch && top) return `${branch} (${top})`;
  return branch || base;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH = no such process (dead). EPERM = alive but not ours (still alive).
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function readHolder(): LockHolder | null {
  try {
    return JSON.parse(readFileSync(lockPath(), 'utf-8')) as LockHolder;
  } catch {
    return null;
  }
}

/**
 * Is the on-disk holder stale (safe to reclaim)? A `kept` lock is never stale —
 * it deliberately outlives its process. On the same host the PID is the source
 * of truth; cross-host we can only use the heartbeat TTL.
 */
function isStale(h: LockHolder): boolean {
  if (h.state === 'kept') return false;
  if (h.hostname === hostname()) return !pidAlive(h.pid);
  return Date.now() - h.beatAt > STALE_TTL_MS;
}

function writeHolder(fd: number, h: LockHolder): void {
  writeFileSync(fd, JSON.stringify(h, null, 2));
}

/**
 * Acquire the run lock for this process. Throws E2eBusyError if another live
 * (non-stale) holder owns it. Registers an exit handler so the lock is released
 * on any process.exit() path (normal, exception, or a SIGINT handler that
 * exits). A signal-killed process with no exit handler leaks the lock, but the
 * next run reclaims it via PID-liveness — that's exactly what staleness is for.
 */
export function acquireRunLock(opts: { test: string; runId: string; allowKept?: boolean }): void {
  mkdirSync(dirname(lockPath()), { recursive: true });

  const holder: LockHolder = {
    pid: process.pid,
    hostname: hostname(),
    session: deriveSession(),
    test: opts.test,
    runId: opts.runId,
    startedAt: new Date().toISOString(),
    beatAt: Date.now(),
    state: 'running',
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    let fd: number;
    try {
      fd = openSync(lockPath(), 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const existing = readHolder();
      // Reclaim when: corrupt/unreadable, the holder is stale, OR this is a
      // `--reuse` run taking over a `kept` stack it's deliberately reusing.
      if (!existing || isStale(existing) || (opts.allowKept && existing.state === 'kept')) {
        try {
          unlinkSync(lockPath());
        } catch {}
        continue;
      }
      throw new E2eBusyError(existing);
    }
    writeHolder(fd, holder);
    closeSync(fd);

    const heartbeat = setInterval(() => {
      // Only refresh while running; a kept lock's beatAt is frozen by design.
      if (!held || held.released || held.keepOnRelease) return;
      try {
        const cur = readHolder();
        if (cur && cur.pid === process.pid) {
          writeFileSync(lockPath(), JSON.stringify({ ...cur, beatAt: Date.now() }, null, 2));
        }
      } catch {}
    }, HEARTBEAT_MS);
    heartbeat.unref();

    held = { keepOnRelease: false, heartbeat, released: false };
    process.on('exit', releaseRunLock);
    return;
  }
  // Two reclaim attempts both lost the race → someone else won fair and square.
  const existing = readHolder();
  throw new E2eBusyError(existing ?? holderUnknown());
}

function holderUnknown(): LockHolder {
  return {
    pid: 0,
    hostname: hostname(),
    session: 'unknown',
    test: '?',
    runId: '?',
    startedAt: new Date().toISOString(),
    beatAt: Date.now(),
    state: 'running',
  };
}

/**
 * Mark the lock to survive process exit in a `kept` state — call when a stack
 * (network/containers) will outlive this process (`--keep`, `up`). The next run
 * then refuses to clobber it until `cele2e release` / `cele2e down`.
 */
export function markKept(): void {
  if (held) held.keepOnRelease = true;
}

/** Release the lock. Idempotent. Honors markKept() (kept-state) vs delete. */
export function releaseRunLock(): void {
  if (!held || held.released) return;
  held.released = true;
  if (held.heartbeat) clearInterval(held.heartbeat);

  if (held.keepOnRelease) {
    const cur = readHolder();
    if (cur && cur.pid === process.pid) {
      try {
        writeFileSync(
          lockPath(),
          JSON.stringify({ ...cur, state: 'kept', beatAt: Date.now() }, null, 2),
        );
      } catch {}
    }
    return;
  }
  try {
    const cur = readHolder();
    if (!cur || cur.pid === process.pid) unlinkSync(lockPath());
  } catch {}
}

/** Forcibly clear the lock regardless of holder — used by `cele2e release`/`down`. */
export function clearLock(): boolean {
  try {
    unlinkSync(lockPath());
    return true;
  } catch {
    return false;
  }
}

/** Current lock state for `cele2e status` (and any poller). */
export function lockStatus(): { free: boolean; holder: LockHolder | null } {
  const h = readHolder();
  if (!h || isStale(h)) return { free: true, holder: null };
  return { free: false, holder: h };
}
