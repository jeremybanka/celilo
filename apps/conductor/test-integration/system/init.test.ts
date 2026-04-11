/**
 * Integration tests for system init command
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { runCli } from '../../src/test-utils/cli';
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

    expect(output).toContain('Initializing Conductor');
    expect(output).toContain('Configure infrastructure');
    expect(output).toContain('conductor service add');
    expect(output).toContain('conductor machine add');
    expect(output).toContain('Network zones');
    expect(output).toContain('Gateway IPs auto-computed');
    expect(output).toContain('System initialization complete');
  });

  test('creates all required configuration keys', () => {
    runCli(ctx.cli, 'system init --accept-defaults');

    // Verify network zones
    const dmzSubnet = runCli(ctx.cli, 'system config get network.dmz.subnet');
    expect(dmzSubnet).toContain('10.0.10.0/24');

    const dmzGateway = runCli(ctx.cli, 'system config get network.dmz.gateway');
    expect(dmzGateway).toContain('10.0.10.1');

    // Verify DNS (primary_domain and admin.email are no longer system config
    // as of MANIFEST_V2 Phase 2 D9 — they moved into the dns_registrar
    // capability and the authentik/caddy modules respectively).
    const dnsPrimary = runCli(ctx.cli, 'system config get dns.primary');
    expect(dnsPrimary).toContain('1.1.1.1');
  });

  test('auto-derives gateway IPs from subnets', () => {
    runCli(ctx.cli, 'system init --accept-defaults');

    // Check all zone gateways
    const dmzGateway = runCli(ctx.cli, 'system config get network.dmz.gateway');
    expect(dmzGateway).toContain('10.0.10.1');

    const appGateway = runCli(ctx.cli, 'system config get network.app.gateway');
    expect(appGateway).toContain('10.0.20.1');

    const secureGateway = runCli(ctx.cli, 'system config get network.secure.gateway');
    expect(secureGateway).toContain('10.0.30.1');

    const internalGateway = runCli(ctx.cli, 'system config get network.internal.gateway');
    expect(internalGateway).toContain('192.168.0.1');
  });

  test('sets all network zone configuration', () => {
    runCli(ctx.cli, 'system init --accept-defaults');

    // Single bridge for all zones
    expect(runCli(ctx.cli, 'system config get network.bridge')).toContain('vmbr0');

    // DMZ zone
    expect(runCli(ctx.cli, 'system config get network.dmz.vlan')).toContain('10');

    // App zone
    expect(runCli(ctx.cli, 'system config get network.app.vlan')).toContain('20');

    // Secure zone
    expect(runCli(ctx.cli, 'system config get network.secure.vlan')).toContain('30');

    // Internal zone
    expect(runCli(ctx.cli, 'system config get network.internal.vlan')).toContain('192');
  });

  test('sets system-wide configuration', () => {
    runCli(ctx.cli, 'system init --accept-defaults');

    // primary_domain and admin.email were removed from system config in
    // MANIFEST_V2 Phase 2 D9.
    expect(runCli(ctx.cli, 'system config get dns.primary')).toContain('1.1.1.1');
    expect(runCli(ctx.cli, 'system config get dns.fallback')).toContain('8.8.8.8');
  });

  test('is idempotent - can re-run safely', () => {
    // First init
    runCli(ctx.cli, 'system init --accept-defaults');

    // Second init should complete successfully (idempotent)
    const output = runCli(ctx.cli, 'system init --accept-defaults');
    expect(output).toContain('System initialized with defaults');
  });

  test('detects SSH key if available', () => {
    runCli(ctx.cli, 'system init --accept-defaults');

    const sshKeyOutput = runCli(ctx.cli, 'system config get ssh.public_key');

    // SSH key should either be detected (contains ssh-) or not set
    // We can't guarantee a key exists in CI, so just check it doesn't error
    expect(sshKeyOutput).not.toContain('Error');
  });
});
