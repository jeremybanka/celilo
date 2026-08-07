import { describe, expect, test } from 'bun:test';
import type { DeployedSystem, SourceForgeCapability } from '@celilo/capabilities';
import { createSilentLogger } from '@celilo/capabilities';
import type { ForgejoBuilderConfig } from '../celilo/types';
import { builderSetup } from './setup';

type RunResult = { stdout: string; stderr: string; ok: boolean };

const config = {
  runner_scope: 'org',
  runner_owner: 'celilo',
  runner_repo: '',
  runner_name: 'celilo-builder',
  labels: 'docker,native',
  forge_fqdn: 'git.example.org',
} as unknown as ForgejoBuilderConfig;

const systems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'builder',
    ipv4_address: '10.0.20.5',
    zone: 'internal',
    infrastructure: { type: 'container_service' },
  },
];

const sourceForge: SourceForgeCapability = {
  async issue_runner_token() {
    return { token: 'reg-token-123' };
  },
  async registerRepo() {
    return { repo: 'celilo/x', protectedBranch: 'main' };
  },
};

/**
 * Mock `run`: answers each remote command by substring. `runnerPresent` and
 * `journalText` drive the .runner-presence and staleness probes. Records every
 * command so tests can assert whether a re-register actually happened.
 */
function makeRun(opts: { runnerPresent: boolean; journalText: string }): ((
  cmd: string,
) => RunResult) & {
  calls: string[];
} {
  const calls: string[] = [];
  const fn = (cmd: string): RunResult => {
    calls.push(cmd);
    const ok = (stdout: string): RunResult => ({ stdout, stderr: '', ok: true });
    if (cmd.includes('.runner && echo PRESENT')) {
      return ok(opts.runnerPresent ? 'PRESENT' : 'ABSENT');
    }
    if (cmd.includes('ActiveEnterTimestamp')) return ok('Mon 2026-07-14 08:00:00 UTC');
    if (cmd.includes('journalctl')) return ok(opts.journalText);
    return ok('');
  };
  return Object.assign(fn, { calls });
}

const didRegister = (run: { calls: string[] }) =>
  run.calls.some((c) => c.includes('register --no-interactive'));
const didClearState = (run: { calls: string[] }) => run.calls.some((c) => c.includes('rm -f'));

describe('builderSetup registration recovery', () => {
  test('registers when .runner is absent', async () => {
    const run = makeRun({ runnerPresent: false, journalText: '' });
    await builderSetup({
      config,
      systems,
      logger: createSilentLogger(),
      capabilities: { source_forge: sourceForge },
      run,
    });
    expect(didRegister(run)).toBe(true);
    expect(didClearState(run)).toBe(false);
  });

  test('skips register when present and online', async () => {
    const run = makeRun({
      runnerPresent: true,
      journalText: 'INFO poller: fetching task\nINFO runner online',
    });
    await builderSetup({
      config,
      systems,
      logger: createSilentLogger(),
      capabilities: { source_forge: sourceForge },
      run,
    });
    expect(didRegister(run)).toBe(false);
  });

  test('re-registers when present but registration is stale', async () => {
    const run = makeRun({
      runnerPresent: true,
      journalText: 'ERRO msg="failed to declare: runner not found"',
    });
    await builderSetup({
      config,
      systems,
      logger: createSilentLogger(),
      capabilities: { source_forge: sourceForge },
      run,
    });
    expect(didRegister(run)).toBe(true);
    expect(didClearState(run)).toBe(true);
  });

  test('force re-registers even when present and no stale marker', async () => {
    const run = makeRun({ runnerPresent: true, journalText: 'all good' });
    await builderSetup({
      config,
      systems,
      logger: createSilentLogger(),
      capabilities: { source_forge: sourceForge },
      run,
      force: true,
    });
    expect(didRegister(run)).toBe(true);
    expect(didClearState(run)).toBe(true);
    // force short-circuits the journal probe entirely
    expect(run.calls.some((c) => c.includes('journalctl'))).toBe(false);
  });
});
