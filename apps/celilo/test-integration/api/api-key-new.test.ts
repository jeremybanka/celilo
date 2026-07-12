import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLIContext } from '@/test-utils/cli-context';
import { type IntegrationTestContext, setupIntegrationTest } from '@/test-utils/integration';

let ctx: IntegrationTestContext;
let cli: CLIContext;
let home: string;

beforeEach(async () => {
  ctx = await setupIntegrationTest();
  home = mkdtempSync(join(tmpdir(), 'celilo-home-'));
  cli = await CLIContext.create('src/cli/index.ts', {
    CELILO_DB_PATH: ctx.dbPath,
    CELILO_DATA_DIR: ctx.dataDir,
    HOME: home,
  });
});

afterEach(async () => {
  await cli.dispose();
  await ctx.cleanup();
  rmSync(home, { recursive: true, force: true });
});

test('api key new generates a keypair and prints enrollment steps', async () => {
  const result = await cli.run('api key new tester');
  result.expectSuccess();

  expect(result.stdout).toContain('Generated API keypair');
  expect(result.stdout).toContain('celilo api grant tester');
  expect(existsSync(join(home, '.ssh', 'celilo-api-tester'))).toBe(true);
  expect(existsSync(join(home, '.ssh', 'celilo-api-tester.pub'))).toBe(true);
});

test('api key new refuses to overwrite an existing key', async () => {
  (await cli.run('api key new dup')).expectSuccess();
  const second = await cli.run('api key new dup');
  expect(second.exitCode).not.toBe(0);
});
