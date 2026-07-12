import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLIContext } from '@/test-utils/cli-context';
import { type IntegrationTestContext, setupIntegrationTest } from '@/test-utils/integration';

let ctx: IntegrationTestContext;
let cli: CLIContext;

beforeEach(async () => {
  ctx = await setupIntegrationTest();
  cli = await CLIContext.create('src/cli/index.ts', {
    CELILO_DB_PATH: ctx.dbPath,
    CELILO_DATA_DIR: ctx.dataDir,
  });
});

afterEach(async () => {
  await cli.dispose();
  await ctx.cleanup();
});

test('api grant → list → authorized-keys → revoke round-trip', async () => {
  // Bring an existing pubkey via a .pub file (path has no spaces).
  const keyPath = join(ctx.dataDir, 'alice.pub');
  writeFileSync(keyPath, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI alice@laptop\n');

  (await cli.run(`api grant alice --key ${keyPath} --can module:deploy,service:*`)).expectSuccess();

  const list = await cli.run('api list');
  expect(list.stdout).toContain('1 principal');

  // authorized-keys uses rawOutput, so the full rendered file comes back as the
  // result — this is where we verify the principal + forced-command wiring.
  const authKeys = await cli.run('api authorized-keys');
  expect(authKeys.stdout).toContain('command="celilo api-serve --principal=alice"');
  expect(authKeys.stdout).toContain('no-pty');
  expect(authKeys.stdout).toContain('ssh-ed25519');

  (await cli.run('api revoke alice')).expectSuccess();

  const listAfter = await cli.run('api list');
  expect(listAfter.stdout).toContain('No API principals');
});

test('api grant rejects a bad public key', async () => {
  const result = await cli.run('api grant bob --key not-a-real-key --can status');
  expect(result.exitCode).not.toBe(0);
});
