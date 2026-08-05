/**
 * Test support: a `CommandRunner` that answers from a table instead of the
 * system.
 *
 * Rungs take their runner injected precisely so this can exist. A rung tested
 * against a fake runner is tested against *captured output from a real
 * machine*, deterministically, with no network — which is the only way the
 * parser-plus-rung path is checkable at all.
 */

import type { CommandRunner, RunResult } from './exec';

export interface FakeResponse {
  stdout?: string;
  stderr?: string;
  code?: number;
  timedOut?: boolean;
  durationMs?: number;
}

/**
 * Route commands by the first argv fragment that matches a table key. Keys are
 * matched as substrings of the joined argv, so `'scutil --dns'` and
 * `'dig @203.0.113.13'` both work.
 */
export function fakeRunner(
  table: Record<string, FakeResponse>,
  fallback: FakeResponse = { code: 1, stderr: 'command not stubbed' },
): CommandRunner & { calls: string[] } {
  const calls: string[] = [];
  const runner = async (argv: readonly string[]): Promise<RunResult> => {
    const joined = argv.join(' ');
    calls.push(joined);
    const key = Object.keys(table).find((k) => joined.includes(k));
    const response = (key === undefined ? fallback : table[key]) ?? fallback;
    return {
      argv,
      code: response.code ?? 0,
      stdout: response.stdout ?? '',
      stderr: response.stderr ?? '',
      timedOut: response.timedOut ?? false,
      durationMs: response.durationMs ?? 1,
    };
  };
  return Object.assign(runner, { calls });
}
