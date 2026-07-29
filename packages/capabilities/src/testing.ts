/**
 * @celilo/capabilities - Testing helpers
 *
 * Small seams and mocks for unit-testing module hook scripts without
 * running real shell commands, SSH, or HTTP requests. Keeps tests fast,
 * deterministic, and isolated from the host machine.
 *
 * Two seams:
 *   - Runner:   for shell/SSH commands (nsupdate, dig, curl, iptables, etc.)
 *   - Fetcher:  for HTTP calls (Technitium API, Namecheap DDNS, router REST)
 *
 * Production code uses `execRunner` (execSync) and global `fetch`.
 * Tests inject `createMockRunner(...)` and `createMockFetcher(...)`.
 */

import { execSync } from 'node:child_process';
import type { HookLogger } from './types';

// ---------- Runner (shell commands) ----------

export interface RunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  timeoutMs?: number;
  input?: string;
  /**
   * Extra environment for the child process, merged over `process.env`. The
   * one thing a command string can't carry safely: a secret placed here never
   * appears in the command (and so never in logs or the recorded mock call).
   */
  env?: Record<string, string>;
}

export type Runner = (cmd: string, opts?: RunOptions) => RunResult;

/**
 * Production Runner backed by Node's execSync. Treats a non-zero exit as
 * `ok: false` rather than throwing, so callers can handle failures as data.
 */
export const execRunner: Runner = (cmd, opts = {}) => {
  try {
    const stdout = execSync(cmd, {
      encoding: 'utf-8',
      timeout: opts.timeoutMs ?? 10_000,
      stdio: ['pipe', 'pipe', 'pipe'],
      input: opts.input,
      env: opts.env ? { ...process.env, ...opts.env } : undefined,
    }).trim();
    return { ok: true, stdout, stderr: '' };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (err.stdout || '').toString().trim(),
      stderr: (err.stderr || err.message || '').toString().trim(),
    };
  }
};

export interface MockRunnerResponse {
  match: string | RegExp;
  result: RunResult;
  /** If true, this response is consumed after the first match. */
  once?: boolean;
}

export interface MockRunnerCall {
  cmd: string;
  input?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
}

export interface MockRunner {
  run: Runner;
  calls: MockRunnerCall[];
}

/**
 * Build a Runner that returns canned results based on command matching.
 * Matchers are tried in order; the first match wins. A command that
 * matches nothing throws — forces tests to cover every code path that
 * issues a command.
 */
export function createMockRunner(responses: MockRunnerResponse[]): MockRunner {
  const calls: MockRunnerCall[] = [];
  const consumed = new Set<number>();
  const run: Runner = (cmd, opts) => {
    calls.push({ cmd, input: opts?.input, timeoutMs: opts?.timeoutMs, env: opts?.env });
    for (let i = 0; i < responses.length; i++) {
      if (consumed.has(i)) continue;
      const { match, result, once } = responses[i];
      const hit = typeof match === 'string' ? cmd.includes(match) : match.test(cmd);
      if (!hit) continue;
      if (once) consumed.add(i);
      return result;
    }
    throw new Error(`createMockRunner: no response matched command:\n  ${cmd}`);
  };
  return { run, calls };
}

// ---------- Fetcher (HTTP requests) ----------

/**
 * The HTTP seam used by capability functions and hooks. Narrower than
 * `typeof fetch` so mocks don't need to supply Bun-only side methods
 * like `preconnect`. Production code passes the global `fetch` directly,
 * which satisfies this signature.
 */
export type Fetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface MockFetchResponse {
  match: string | RegExp;
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** If true, this response is consumed after the first match. */
  once?: boolean;
}

export interface MockFetchCall {
  url: string;
  init?: RequestInit;
}

export interface MockFetcher {
  fetch: Fetcher;
  calls: MockFetchCall[];
}

/**
 * Build a Fetcher that returns canned responses based on URL matching.
 * Default status is 200. A URL that matches nothing throws.
 *
 * `body` is JSON-stringified when not a string; `response.json()` will
 * parse objects back, `response.text()` returns the stringified form.
 */
export function createMockFetcher(responses: MockFetchResponse[]): MockFetcher {
  const calls: MockFetchCall[] = [];
  const consumed = new Set<number>();
  const fetcher: Fetcher = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });

    for (let i = 0; i < responses.length; i++) {
      if (consumed.has(i)) continue;
      const r = responses[i];
      const hit = typeof r.match === 'string' ? url.includes(r.match) : r.match.test(url);
      if (!hit) continue;

      if (r.once) consumed.add(i);

      const status = r.status ?? 200;
      const isJsonBody = r.body !== undefined && typeof r.body !== 'string';
      const bodyText =
        typeof r.body === 'string'
          ? r.body
          : r.body === undefined
            ? ''
            : JSON.stringify(r.body);

      // Default to application/json when the caller passed an object body
      // so `response.json()` on the other side doesn't see a blank
      // content-type and bail out.
      const headers = new Headers(r.headers);
      if (isJsonBody && !headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }

      return new Response(bodyText, { status, headers });
    }

    throw new Error(`createMockFetcher: no response matched URL:\n  ${url}`);
  };
  return { fetch: fetcher, calls };
}

// ---------- Logger ----------

export interface LoggerMessage {
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface CapturingLogger extends HookLogger {
  messages: LoggerMessage[];
}

/** A HookLogger that captures messages in-memory instead of printing. */
export function createSilentLogger(): CapturingLogger {
  const messages: LoggerMessage[] = [];
  return {
    messages,
    info: (m) => {
      messages.push({ level: 'info', message: m });
    },
    warn: (m) => {
      messages.push({ level: 'warn', message: m });
    },
    error: (m) => {
      messages.push({ level: 'error', message: m });
    },
    success: (m) => {
      messages.push({ level: 'success', message: m });
    },
  };
}
