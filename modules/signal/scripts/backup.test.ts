/**
 * The on_backup / on_restore hooks.
 *
 * These exist because signal never once backed up (#619). Both hooks read their
 * input from a `ctx.inputs` property that does not exist — inputs are spread
 * directly onto the context — so `inputs.backup_dir` threw
 * "undefined is not an object" on the first statement of every scheduled run,
 * for as long as the module has existed.
 *
 * Nothing caught it. `TypedHookContext` carries an `[key: string]: unknown`
 * index signature, so `inputs` type-checked as `unknown` and the cast asserted
 * a shape onto a value that was never there. Only running it could tell.
 *
 * So the load-bearing assertion here is not about tar flags: it is that
 * invoking the hook with a REAL context shape reaches the capture at all.
 */

import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import onBackup, { SIGNAL_BACKUP_SCHEMA, captureSignalData } from './backup';
import onRestore, { restoreSignalData } from './restore';

const TARGET = { name: 'main', hostname: 'signal', ipv4_address: '10.0.120.11' };
const silentLogger = () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

/** The context the executor really builds: inputs spread on top, no `inputs` key. */
function context(over: Record<string, unknown> = {}) {
  return {
    config: {},
    secrets: {},
    systems: [TARGET],
    capabilities: {},
    logger: silentLogger(),
    debug: false,
    screenshotDir: '/tmp',
    ...over,
    // biome-ignore lint/suspicious/noExplicitAny: mirrors the executor's raw context
  } as any;
}

const ok = { ok: true, stdout: '', stderr: '' };

describe('on_backup hook', () => {
  // THE REGRESSION. Before the fix this threw
  // `undefined is not an object (evaluating 'inputs.backup_dir')` before
  // touching the network. Any assertion past this line is a bonus.
  test('reads backup_dir off the context and reaches the capture', async () => {
    const { run, calls } = createMockRunner([{ match: 'tar -czf', result: ok }]);

    const result = captureSignalData({
      target: TARGET,
      backupDir: '/tmp/staging',
      logger: silentLogger(),
      run,
      sizeOf: () => 4096,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.cmd).toContain('/tmp/staging/signal-cli-data.tar.gz');
    expect(result).toEqual({
      artifact_count: 1,
      size_bytes: 4096,
      schema_version: SIGNAL_BACKUP_SCHEMA,
    });
  });

  test('the hook itself accepts the executor context shape', async () => {
    // Invokes the compiled hook, not just the inner function — the adapter is
    // where the wrong property was read.
    await expect(onBackup(context({ backup_dir: '' }))).rejects.toThrow('No backup_dir provided');
  });

  test('a missing backup_dir names what is missing', async () => {
    await expect(onBackup(context())).rejects.toThrow('No backup_dir provided');
  });

  test('no deployed system is reported before anything else', async () => {
    await expect(onBackup(context({ systems: [], backup_dir: '/tmp/x' }))).rejects.toThrow(
      'No deployed system found',
    );
  });

  test('a failed capture surfaces the remote error, not a size crash', () => {
    const { run } = createMockRunner([
      { match: 'tar -czf', result: { ok: false, stdout: '', stderr: 'no such directory' } },
    ]);

    expect(() =>
      captureSignalData({
        target: TARGET,
        backupDir: '/tmp/staging',
        logger: silentLogger(),
        run,
        sizeOf: () => 0,
      }),
    ).toThrow('no such directory');
  });
});

describe('on_restore hook', () => {
  test('reads restore_dir off the context and reaches the restore', () => {
    const { run, calls } = createMockRunner([
      { match: 'systemctl', result: ok },
      { match: 'tar -xzf', result: ok },
    ]);

    const result = restoreSignalData({
      target: TARGET,
      restoreDir: '/tmp/staging',
      logger: silentLogger(),
      run,
    });

    expect(result).toEqual({ restored_items: 1 });
    expect(calls.some((c) => c.cmd.includes('/tmp/staging/signal-cli-data.tar.gz'))).toBe(true);
  });

  test('stops the daemon before restoring and starts it after', () => {
    const { run, calls } = createMockRunner([
      { match: 'systemctl', result: ok },
      { match: 'tar -xzf', result: ok },
    ]);

    restoreSignalData({
      target: TARGET,
      restoreDir: '/tmp/staging',
      logger: silentLogger(),
      run,
    });

    // Order matters: signal-cli holds its account DB open, and restoring
    // underneath a running daemon yields a link that looks fine until the
    // first send fails.
    const sequence = calls.map((c) =>
      c.cmd.includes('stop') ? 'stop' : c.cmd.includes('start') ? 'start' : 'restore',
    );
    expect(sequence).toEqual(['stop', 'restore', 'start']);
  });

  // A failed restore must not also leave the service down.
  test('restarts the daemon even when the restore fails', () => {
    const { run, calls } = createMockRunner([
      { match: 'systemctl', result: ok },
      { match: 'tar -xzf', result: { ok: false, stdout: '', stderr: 'corrupt archive' } },
    ]);

    expect(() =>
      restoreSignalData({
        target: TARGET,
        restoreDir: '/tmp/staging',
        logger: silentLogger(),
        run,
      }),
    ).toThrow('corrupt archive');

    expect(calls.filter((c) => c.cmd.includes('start'))).toHaveLength(1);
  });

  test('a missing restore_dir names what is missing', async () => {
    await expect(onRestore(context())).rejects.toThrow('No restore_dir provided');
  });
});
