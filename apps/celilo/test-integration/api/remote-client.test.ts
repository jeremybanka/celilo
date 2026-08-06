import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type IntegrationTestContext, setupIntegrationTest } from '@/test-utils/integration';
import { type RemoteTransport, runRemoteClient } from '@celilo/core';

const CLI = join(import.meta.dir, '../../src/cli/index.ts');
const PUBKEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI tester@host';
const DISCARD = { write() {} };

let ctx: IntegrationTestContext;

beforeEach(async () => {
  ctx = await setupIntegrationTest();
});

afterEach(async () => {
  await ctx.cleanup();
});

function childEnv(): Record<string, string | undefined> {
  return { ...process.env, CELILO_DB_PATH: ctx.dbPath, CELILO_DATA_DIR: ctx.dataDir };
}

function grant(name: string, grants: string): void {
  const keyPath = join(ctx.dataDir, `${name}.pub`);
  writeFileSync(keyPath, `${PUBKEY}\n`);
  const result = Bun.spawnSync(
    [process.execPath, CLI, 'api', 'grant', name, '--key', keyPath, '--can', grants],
    { env: childEnv() },
  );
  if (result.exitCode !== 0) {
    throw new Error(`api grant failed: ${result.stderr.toString()}`);
  }
}

/** A transport that runs `api-serve` locally instead of ssh — same protocol. */
function localApiServe(principal: string): (dest: string) => RemoteTransport {
  return () => {
    const proc = Bun.spawn([process.execPath, CLI, 'api-serve', `--principal=${principal}`], {
      env: childEnv(),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
    });
    return {
      stdin: proc.stdin,
      stdout: proc.stdout,
      kill: () => proc.kill(),
      exited: proc.exited,
    };
  };
}

test('client runs an authorized command and returns exit 0', async () => {
  grant('tester', '*');
  const outcome = await runRemoteClient('ignored', ['module', 'list'], {
    openTransport: localApiServe('tester'),
    out: DISCARD,
  });
  expect(outcome).toEqual({ status: 'result', exitCode: 0 });
}, 30_000);

test('client surfaces a denied command as exit 126', async () => {
  grant('reader', 'status');
  const outcome = await runRemoteClient('ignored', ['module', 'list'], {
    openTransport: localApiServe('reader'),
    out: DISCARD,
  });
  expect(outcome).toEqual({ status: 'result', exitCode: 126 });
}, 30_000);

test('client with no command returns exit 2', async () => {
  const outcome = await runRemoteClient('ignored', [], {
    openTransport: localApiServe('tester'),
    out: DISCARD,
  });
  expect(outcome).toEqual({ status: 'result', exitCode: 2 });
});
