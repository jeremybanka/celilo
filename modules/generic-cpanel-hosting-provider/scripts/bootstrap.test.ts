import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { bootstrapAccounts } from './bootstrap';

const ACCOUNTS = { 'example.com': 'theglo18@example.com:7822' };
const KEY_WORKS = { match: 'celilo-key-ok', result: { ok: true, stdout: 'celilo-key-ok', stderr: '' } };
const KEY_FAILS = { match: 'celilo-key-ok', result: { ok: false, stdout: '', stderr: 'Permission denied' } };
const COPY_ID_OK = { match: 'ssh-copy-id', result: { ok: true, stdout: '', stderr: '' } };

describe('bootstrapAccounts', () => {
  test('installs the key with the password, verifies it, and discards the password', () => {
    const runner = createMockRunner([
      { ...KEY_FAILS, once: true },
      COPY_ID_OK,
      KEY_WORKS,
    ]);
    const out = bootstrapAccounts({
      accounts: ACCOUNTS,
      pendingPasswords: { 'example.com': 'hunter2' },
      runner: runner.run,
      logger: createSilentLogger(),
    });

    // The password reaches ssh through the ENV, never the command string.
    const copyId = runner.calls.find((c) => c.cmd.includes('ssh-copy-id'));
    expect(copyId?.cmd).not.toContain('hunter2');
    expect(copyId?.env?.CELILO_SSH_PASSWORD).toBe('hunter2');
    expect(copyId?.cmd).toContain('-p 7822');
    // Password auth is FORCED, so a wrong password can't be masked by the key.
    expect(copyId?.cmd).toContain('PubkeyAuthentication=no');

    expect(out).toEqual({ bootstrap_passwords: '{}' });
  });

  test('no-ops when the key is already installed (control-panel path)', () => {
    const runner = createMockRunner([KEY_WORKS]);
    const out = bootstrapAccounts({
      accounts: ACCOUNTS,
      pendingPasswords: { 'example.com': 'hunter2' },
      runner: runner.run,
      logger: createSilentLogger(),
    });
    expect(runner.calls.some((c) => c.cmd.includes('ssh-copy-id'))).toBe(false);
    expect(out).toEqual({ bootstrap_passwords: '{}' });
  });

  test('throws when key auth still fails after the install', () => {
    const runner = createMockRunner([KEY_FAILS, COPY_ID_OK]);
    expect(() =>
      bootstrapAccounts({
        accounts: ACCOUNTS,
        pendingPasswords: { 'example.com': 'hunter2' },
        runner: runner.run,
        logger: createSilentLogger(),
      }),
    ).toThrow(/key-based SSH still does not work/);
  });

  test('throws with actionable guidance when the password is rejected', () => {
    const runner = createMockRunner([
      KEY_FAILS,
      { match: 'ssh-copy-id', result: { ok: false, stdout: '', stderr: 'Permission denied' } },
    ]);
    expect(() =>
      bootstrapAccounts({
        accounts: ACCOUNTS,
        pendingPasswords: { 'example.com': 'nope' },
        runner: runner.run,
        logger: createSilentLogger(),
      }),
    ).toThrow(/Could not install celilo's SSH key/);
  });

  test('keeps a password whose account has no coordinates rather than losing it', () => {
    const runner = createMockRunner([]);
    const out = bootstrapAccounts({
      accounts: {},
      pendingPasswords: { 'orphan.com': 'hunter2' },
      runner: runner.run,
      logger: createSilentLogger(),
    });
    expect(JSON.parse(out.bootstrap_passwords)).toEqual({ 'orphan.com': 'hunter2' });
  });

  test('nothing pending is a clean no-op', () => {
    const runner = createMockRunner([]);
    expect(
      bootstrapAccounts({
        accounts: ACCOUNTS,
        pendingPasswords: {},
        runner: runner.run,
        logger: createSilentLogger(),
      }),
    ).toEqual({ bootstrap_passwords: '{}' });
    expect(runner.calls).toHaveLength(0);
  });
});
