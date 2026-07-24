/**
 * Integration tests for system init command
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { runCli, runCliExpectingFailure } from '../../src/test-utils/cli';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('System Init Command', () => {
  let ctx: IntegrationTestContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  test('initializes system with --accept-defaults', () => {
    const output = runCli(ctx.cli, 'system init --accept-defaults');

    expect(output).toContain('Initializing Celilo');
    expect(output).toContain('Configure infrastructure');
    expect(output).toContain('celilo service add');
    expect(output).toContain('celilo machine add');
    expect(output).toContain('System initialization complete');
  });

  test('records the system.initialized sentinel', () => {
    runCli(ctx.cli, 'system init --accept-defaults');

    // Initialization is tracked by an explicit sentinel now, not by a
    // seeded network row (openspec/specs/progressive-zone-disclosure/spec.md).
    expect(runCli(ctx.cli, 'system config get system.initialized')).toContain('true');
  });

  test('seeds network.bridge but NOT zone subnets or DNS', () => {
    runCli(ctx.cli, 'system init --accept-defaults');

    // network.bridge keeps its default (a container-service concept, not a
    // zone address).
    expect(runCli(ctx.cli, 'system config get network.bridge')).toContain('vmbr0');

    // Network/DNS addressing is no longer defaulted: `internal` is
    // discovered at celilo-mgmt install, `dmz`/`app`/`secure` appear only
    // when a firewall module provides them, and DNS is discovered. So these
    // keys are absent right after a bare init.
    for (const key of [
      'network.dmz.subnet',
      'network.app.subnet',
      'network.secure.subnet',
      'network.internal.subnet',
      'network.dmz.gateway',
      'network.dmz.vlan',
      'dns.primary',
      'dns.fallback',
    ]) {
      expect(runCliExpectingFailure(ctx.cli, `system config get ${key}`)).toContain('not found');
    }
  });

  test('is idempotent - can re-run safely', () => {
    // First init
    runCli(ctx.cli, 'system init --accept-defaults');

    // Second init should complete successfully (idempotent)
    const output = runCli(ctx.cli, 'system init --accept-defaults');
    expect(output).toContain('System initialized with defaults');
  });

  test('does not error when reading the SSH key', () => {
    runCli(ctx.cli, 'system init --accept-defaults');

    // ssh.public_key is set only if a key was auto-detected in ~/.ssh.
    // Either outcome is fine; we only assert the command behaves sanely.
    try {
      const out = runCli(ctx.cli, 'system config get ssh.public_key');
      expect(out).toContain('ssh.public_key');
    } catch (err) {
      // "not found" is acceptable (no key in ~/.ssh on this host).
      expect((err as Error).message).toContain('not found');
    }
  });
});
