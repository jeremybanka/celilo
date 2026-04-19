/**
 * cele2e scaffold — generate a new e2e test file from template.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const green = '\x1b[32m';
const dim = '\x1b[2m';
const reset = '\x1b[0m';

interface ScaffoldOptions {
  testDir: string;
  name: string;
}

function toTitleCase(kebab: string): string {
  return kebab
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function generateTestTemplate(name: string): string {
  const title = toTitleCase(name);
  return `/**
 * ${title} E2E Test
 *
 * Tests that ${title} deploys and operates correctly through Celilo's infrastructure.
 *
 * Run: cele2e run ${name}
 * Run (reuse): cele2e run --reuse ${name}
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress, reconnectNetwork } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const REUSE = process.argv.includes('--reuse');
const PROJECT_NAME = 'celilo-e2e-${name}';

describe('${name}', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(stage: string) {
    if (stageError) {
      throw new Error(\`Skipped: \${stage} — \${stageError}\`);
    }
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('start network', async () => {
    if (REUSE) {
      net = await reconnectNetwork(PROJECT_NAME);
      return;
    }

    net = await network({ projectName: PROJECT_NAME })
      .dmz({ 'machine-1': '10.0.10.10' })
      // .app({ 'app-1': '10.0.20.10' })
      .start();
  }, 120_000);

  test('deploy', async () => {
    requireStage('deploy');
    try {
      progress('importing module', 'module imported');
      await net.celilo('module import /path/to/module.netapp');
      progress.done();

      progress('deploying', 'deployed');
      await net.celilo('module deploy my-module');
      progress.done();
    } catch (error) {
      stageError = String(error);
      throw error;
    }
  }, 300_000);

  test('verify', async () => {
    requireStage('verify');
    // TODO: add verification steps
    // const result = await net.exec('machine-1', 'curl -s http://localhost');
    // expect(result.exitCode).toBe(0);
  }, 60_000);
});
`;
}

export function runScaffold(options: ScaffoldOptions): void {
  const { testDir, name } = options;

  const testsDir = join(testDir, 'tests');
  mkdirSync(testsDir, { recursive: true });

  const outPath = join(testsDir, `${name}.test.ts`);
  if (existsSync(outPath)) {
    console.error(`Error: ${outPath} already exists`);
    process.exit(1);
  }

  writeFileSync(outPath, generateTestTemplate(name));
  console.log(`${green}✔${reset} Created ${outPath}`);
  console.log(`\n${dim}Run it with:\n  cele2e run ${name}${reset}`);
}
