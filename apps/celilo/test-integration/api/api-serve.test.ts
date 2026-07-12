import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ServerMessage, ServerMessageSchema } from '@/api/protocol';
import { type IntegrationTestContext, setupIntegrationTest } from '@/test-utils/integration';

const CLI = join(import.meta.dir, '../../src/cli/index.ts');
const PUBKEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI tester@host';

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

/** Enroll a principal with the given grants (via the real `api grant` command). */
function grant(name: string, grants: string): void {
  const keyPath = join(ctx.dataDir, `${name}.pub`);
  writeFileSync(keyPath, `${PUBKEY}\n`);
  const result = Bun.spawnSync(
    [process.execPath, CLI, 'api', 'grant', name, '--key', keyPath, '--can', grants],
    { env: childEnv() },
  );
  if (result.exitCode !== 0) {
    throw new Error(`api grant failed: ${result.stderr.toString()}${result.stdout.toString()}`);
  }
}

/** Run api-serve as `principal`, send one command, collect messages until `result`. */
async function runOne(principal: string, argv: string[]): Promise<ServerMessage[]> {
  const child = Bun.spawn([process.execPath, CLI, 'api-serve', `--principal=${principal}`], {
    env: childEnv(),
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  child.stdin.write(`${JSON.stringify({ type: 'command', argv })}\n`);
  await child.stdin.flush();

  const messages: ServerMessage[] = [];
  const decoder = new TextDecoder();
  let buffer = '';

  outer: for await (const chunk of child.stdout) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
      if (!line.trim()) continue;
      const msg = ServerMessageSchema.parse(JSON.parse(line));
      messages.push(msg);
      if (msg.type === 'result') break outer;
    }
  }

  child.kill();
  return messages;
}

test('authorized command runs and streams a result', async () => {
  grant('tester', '*');
  const messages = await runOne('tester', ['module', 'list']);

  expect(messages[0]).toEqual({ type: 'ready', protocolVersion: 1 });
  const result = messages.find((m) => m.type === 'result');
  expect(result).toMatchObject({ type: 'result', success: true, exitCode: 0 });
}, 30_000);

test('unauthorized command is denied and never runs', async () => {
  grant('reader', 'status'); // may run `status`, not `module:list`
  const messages = await runOne('reader', ['module', 'list']);

  expect(messages.some((m) => m.type === 'error' && m.error.includes('permission denied'))).toBe(
    true,
  );
  const result = messages.find((m) => m.type === 'result');
  expect(result).toMatchObject({ type: 'result', success: false, exitCode: 126 });
}, 30_000);

test('malformed message yields a protocol error', async () => {
  grant('tester', '*');
  const child = Bun.spawn([process.execPath, CLI, 'api-serve', '--principal=tester'], {
    env: childEnv(),
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  child.stdin.write('not json at all\n');
  await child.stdin.flush();

  const decoder = new TextDecoder();
  let buffer = '';
  let sawError = false;

  outer: for await (const chunk of child.stdout) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
      if (!line.trim()) continue;
      const msg = ServerMessageSchema.parse(JSON.parse(line));
      if (msg.type === 'error') {
        sawError = true;
        break outer;
      }
    }
  }

  child.kill();
  expect(sawError).toBe(true);
}, 15_000);
