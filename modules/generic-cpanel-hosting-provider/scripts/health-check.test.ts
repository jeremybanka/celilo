import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { cpanelHealthCheck } from './health-check';

const ACCOUNTS: Record<string, string> = { 'example.com': 'theglo18@example.com:7822' };
const KEY_WORKS = {
  match: 'celilo-key-ok',
  result: { ok: true, stdout: 'celilo-key-ok', stderr: '' },
};
const DOCROOT = {
  match: 'documentroot',
  result: { ok: true, stdout: '/home/theglo18/example.com', stderr: '' },
};

function check(responses: Parameters<typeof createMockRunner>[0], accounts = ACCOUNTS) {
  const runner = createMockRunner(responses);
  return {
    runner,
    result: cpanelHealthCheck({
      accounts,
      docrootOverrides: {},
      runner: runner.run,
      logger: createSilentLogger(),
    }),
  };
}

describe('cpanelHealthCheck', () => {
  test('healthy when key SSH works and the docroot is writable', () => {
    const { result } = check([
      KEY_WORKS,
      DOCROOT,
      { match: 'test -d', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    expect(result?.status).toBe('healthy');
    expect(result?.checks[0].message).toContain('/home/theglo18/example.com');
  });

  test('unhealthy when the docroot is not writable', () => {
    const { result } = check([
      KEY_WORKS,
      DOCROOT,
      { match: 'test -d', result: { ok: false, stdout: '', stderr: '' } },
    ]);
    expect(result?.status).toBe('unhealthy');
  });

  test('unhealthy when key-based SSH does not connect', () => {
    const { result } = check([
      { match: 'celilo-key-ok', result: { ok: false, stdout: '', stderr: 'Permission denied' } },
    ]);
    expect(result?.status).toBe('unhealthy');
    expect(result?.checks[0].message).toContain('Permission denied');
  });

  test('checks plumbing only — it never fetches a page', () => {
    const { runner } = check([
      KEY_WORKS,
      DOCROOT,
      { match: 'test -d', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    // Content correctness is the CONSUMER module's health_check.
    expect(runner.calls.some((c) => c.cmd.includes('curl') || c.cmd.includes('http'))).toBe(false);
  });

  test('an idle provider with no accounts is healthy, not broken', () => {
    const { result } = check([], {});
    expect(result?.status).toBe('healthy');
  });
});
