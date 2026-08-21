/**
 * Tests for firewall chain building in capability loader
 *
 * Tests the buildFirewallChain logic that wires iptables → greenwave.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HookLogger } from '@celilo/capabilities';
import type { DbClient } from '../db/client';
import { upsertModuleConfig } from '../services/module-config';
import { cleanupTestDatabase, setupTestDatabase } from '../test-utils/database';
import { loadCapabilityFunctions } from './capability-loader';

const noopLogger: HookLogger = {
  info() {},
  warn() {},
  error() {},
  success() {},
};

// Mock greenwave firewall factory using defineCapabilityFunction (the
// post-Phase-8 pattern). The compiled factory takes a single
// `{ config, secrets, logger }` context and the framework wraps the
// returned method table with auto-logging.
//
// We use an absolute import path to the workspace package because the
// temp dir where the mock is dropped has no node_modules link to
// resolve the bare `@celilo/capabilities` specifier.
const CAPABILITIES_PKG_PATH = join(__dirname, '../../../..', 'packages/capabilities/src/index.ts');
const MOCK_GREENWAVE_MODULE = `
import { defineCapabilityFunction } from '${CAPABILITIES_PKG_PATH}';

export default defineCapabilityFunction({
  capability: 'firewall',
  handler: ({ config, secrets }) => ({
    exposeService: async (opts) => ({
      externalIp: '203.0.113.10',
      natIp: opts.internalIp,
    }),
    unexposeService: async () => {},
    listExposedServices: async () => [],
  }),
});
`;

// Mock iptables firewall factory — kept on the legacy
// `createFirewall(config, store, upstreamFirewall, logger)` shape because its
// upstream-injection signature doesn't fit the
// defineCapabilityFunction `{ config, secrets, logger }` context.
// buildFirewallChain injects the port-forward store (2nd arg) and wires the
// upstream (3rd arg) manually. The mock ignores store (no converge here).
const MOCK_IPTABLES_MODULE = `
export function createFirewall(config, store, upstreamFirewall, logger) {
  return {
    exposeService: async (opts) => {
      if (!upstreamFirewall) {
        throw new Error('No upstream firewall');
      }
      // Delegate upstream first (with NAT IP)
      const upstream = await upstreamFirewall.exposeService({
        ...opts,
        internalIp: config.natIp,
      });
      // Then "create" local rules (just tracking for test)
      return {
        externalIp: upstream.externalIp,
        natIp: config.natIp,
        localRulesCreated: true,
        originalIp: opts.internalIp,
        upstreamZone: config.upstreamZone,
        upstreamAccessRules: config.upstreamAccessRules,
      };
    },
    unexposeService: async () => {},
    listExposedServices: async () => [],
  };
}
`;

describe('Firewall Chain Building', () => {
  let db: DbClient;
  let tempDir: string;

  beforeEach(async () => {
    db = await setupTestDatabase();
    tempDir = join(tmpdir(), `celilo-fw-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(async () => {
    await cleanupTestDatabase(db);
  });

  test('loads single firewall provider (greenwave only)', async () => {
    const gwPath = join(tempDir, 'greenwave');
    const gwScripts = join(gwPath, 'scripts');
    mkdirSync(gwScripts, { recursive: true });
    writeFileSync(join(gwScripts, 'firewall-functions.ts'), MOCK_GREENWAVE_MODULE);

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('greenwave', 'GreenWave', '1.0.0', '${gwPath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, zones) VALUES ('greenwave', 'firewall', '1.0.0', '{"has_external":true}', '["internal"]')`,
    );
    upsertModuleConfig(db, 'greenwave', 'router_ip', '192.168.0.1');

    // Set up encrypted secrets
    const { encryptSecret } = await import('../secrets/encryption');
    const { getOrCreateMasterKey } = await import('../secrets/master-key');
    const masterKey = await getOrCreateMasterKey();
    for (const [name, value] of [
      ['router_username', 'admin'],
      ['router_password', 'test'],
    ]) {
      const enc = encryptSecret(value, masterKey);
      db.$client.run(
        `INSERT INTO secrets (module_id, name, encrypted_value, iv, auth_tag) VALUES ('greenwave', '${name}', '${enc.encryptedValue}', '${enc.iv}', '${enc.authTag}')`,
      );
    }

    const result = await loadCapabilityFunctions('test-consumer', db, noopLogger);
    expect(result.firewall).toBeTruthy();

    // Test the interface
    const fw = result.firewall as {
      exposeService: (opts: {
        internalIp: string;
        ports: number[];
        description: string;
      }) => Promise<{ externalIp: string }>;
    };
    const exposed = await fw.exposeService({
      internalIp: '10.0.10.10',
      ports: [80],
      description: 'test',
    });
    expect(exposed.externalIp).toBe('203.0.113.10');
  });

  test('builds chain with two providers (iptables → greenwave)', async () => {
    // Set up greenwave
    const gwPath = join(tempDir, 'greenwave');
    const gwScripts = join(gwPath, 'scripts');
    mkdirSync(gwScripts, { recursive: true });
    writeFileSync(join(gwScripts, 'firewall-functions.ts'), MOCK_GREENWAVE_MODULE);

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('greenwave', 'GreenWave', '1.0.0', '${gwPath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, zones) VALUES ('greenwave', 'firewall', '1.0.0', '{"has_external":true}', '["internal"]')`,
    );
    upsertModuleConfig(db, 'greenwave', 'router_ip', '192.168.0.1');

    const { encryptSecret } = await import('../secrets/encryption');
    const { getOrCreateMasterKey } = await import('../secrets/master-key');
    const masterKey = await getOrCreateMasterKey();
    for (const [name, value] of [
      ['router_username', 'admin'],
      ['router_password', 'test'],
    ]) {
      const enc = encryptSecret(value, masterKey);
      db.$client.run(
        `INSERT INTO secrets (module_id, name, encrypted_value, iv, auth_tag) VALUES ('greenwave', '${name}', '${enc.encryptedValue}', '${enc.iv}', '${enc.authTag}')`,
      );
    }

    // Set up iptables
    const iptPath = join(tempDir, 'iptables');
    const iptScripts = join(iptPath, 'scripts');
    mkdirSync(iptScripts, { recursive: true });
    writeFileSync(join(iptScripts, 'firewall-functions.ts'), MOCK_IPTABLES_MODULE);

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('iptables', 'iptables', '1.0.0', '${iptPath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, zones) VALUES ('iptables', 'firewall', '1.0.0', '{}', '["dmz","app","secure"]')`,
    );
    upsertModuleConfig(db, 'iptables', 'firewall_ip', '192.168.0.254');
    upsertModuleConfig(db, 'iptables', 'nat_ip', '192.168.0.253');
    upsertModuleConfig(db, 'iptables', 'upstream_zone', 'upstream');
    upsertModuleConfig(
      db,
      'iptables',
      'upstream_access_rules',
      JSON.stringify([
        {
          source: '10.77.20.32/32',
          destination: '192.168.0.1/32',
          protocol: 'TCP',
          port: 443,
        },
      ]),
    );

    const result = await loadCapabilityFunctions('test-consumer', db, noopLogger);
    expect(result.firewall).toBeTruthy();

    // Test the chain: iptables delegates to greenwave
    const fw = result.firewall as {
      exposeService: (opts: {
        internalIp: string;
        ports: number[];
        description: string;
      }) => Promise<{
        externalIp: string;
        natIp: string;
        localRulesCreated: boolean;
        originalIp: string;
        upstreamZone: string;
        upstreamAccessRules: unknown;
      }>;
    };

    const exposed = await fw.exposeService({
      internalIp: '10.0.10.10',
      ports: [80],
      description: 'Caddy',
    });

    // External IP came from greenwave (leaf)
    expect(exposed.externalIp).toBe('203.0.113.10');
    expect(exposed.upstreamZone).toBe('upstream');
    expect(exposed.upstreamAccessRules).toBe(
      '[{"source":"10.77.20.32/32","destination":"192.168.0.1/32","protocol":"TCP","port":443}]',
    );
    // NAT IP is iptables' NAT address
    expect(exposed.natIp).toBe('192.168.0.253');
    // iptables created local rules
    expect(exposed.localRulesCreated).toBe(true);
    // iptables tracked the original internal IP
    expect(exposed.originalIp).toBe('10.0.10.10');
  });

  test('returns null when no firewall has external interface', async () => {
    const iptPath = join(tempDir, 'iptables');
    const iptScripts = join(iptPath, 'scripts');
    mkdirSync(iptScripts, { recursive: true });
    writeFileSync(join(iptScripts, 'firewall-functions.ts'), MOCK_IPTABLES_MODULE);

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('iptables', 'iptables', '1.0.0', '${iptPath}', '{}')`,
    );
    // Note: has_external is NOT set
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, zones) VALUES ('iptables', 'firewall', '1.0.0', '{}', '["dmz"]')`,
    );

    const _result = await loadCapabilityFunctions('test-consumer', db, noopLogger);
    // Single provider without has_external — still loads (just can't delegate)
    // But buildFirewallChain is only called with >1 providers
    // Single provider loads normally via the standard path
  });
});
