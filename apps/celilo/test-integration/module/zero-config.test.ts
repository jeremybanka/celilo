/**
 * Zero-Configuration Module Tests (Phase 0 Part 4)
 *
 * Tests automatic configuration of modules:
 * - Well-known capability auto-assignment (hostname, zone)
 * - IPAM auto-allocation (vmid, container_ip)
 * - Zone-based networking (gateway, vlan, subnet, bridge)
 * - VM resource defaults (cores, memory, disk, storage)
 *
 * NOTE: These tests use direct imports from src/ and in-memory databases.
 * Run with `bun test` - vitest is incompatible due to Bun-specific module resolution.
 * See package.json "test:integration:module:zero-config" script.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import {
  capabilities,
  ipAllocations,
  moduleConfigs,
  modules,
  systemConfig,
} from '../../src/db/schema';
import type { ModuleManifest } from '../../src/manifest/schema';
import { validateWellKnownCapabilities } from '../../src/module/import';
import { cleanupTestDatabase, setupTestDatabase } from '../../src/test-utils/database';
import { buildResolutionContext } from '../../src/variables/context';

describe('Zero-Configuration Modules', () => {
  let db: BunSQLiteDatabase;

  beforeEach(async () => {
    db = await setupTestDatabase();

    // Set up system network configuration for zones
    const networkConfigs = [
      { key: 'network.dmz.gateway', value: '10.0.10.1' },
      { key: 'network.dmz.vlan', value: '10' },
      { key: 'network.dmz.subnet', value: '10.0.10.0/24' },
      { key: 'network.bridge', value: 'vmbr0' },
      { key: 'network.app.gateway', value: '10.0.20.1' },
      { key: 'network.app.vlan', value: '20' },
      { key: 'network.app.subnet', value: '10.0.20.0/24' },
      { key: 'network.secure.gateway', value: '10.0.30.1' },
      { key: 'network.secure.vlan', value: '30' },
      { key: 'network.secure.subnet', value: '10.0.30.0/24' },
    ];

    for (const config of networkConfigs) {
      db.insert(systemConfig)
        .values(config)
        .onConflictDoUpdate({
          target: systemConfig.key,
          set: { value: config.value },
        })
        .run();
    }
  });

  afterEach(async () => {
    // Clean up test database
    await cleanupTestDatabase(db);
  });

  describe('Well-Known Capability Auto-Assignment', () => {
    test('should auto-assign hostname and zone for public_web capability', async () => {
      const manifest: ModuleManifest = {
        id: 'test-caddy',
        name: 'Test Caddy',
        version: '1.0.0',
        description: 'Test module',
        provides: {
          capabilities: [
            {
              name: 'public_web',
              version: '1.0.0',
              data: {},
            },
          ],
        },
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      // Insert module
      db.insert(modules)
        .values({
          id: 'test-caddy',
          name: 'Test Caddy',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/caddy',
        })
        .run();

      // Build resolution context (triggers auto-config)
      const context = await buildResolutionContext('test-caddy', db);

      // Verify hostname and zone auto-assigned
      expect(context.selfConfig.hostname).toBe('www');
      expect(context.selfConfig.zone).toBe('dmz');

      // Verify stored in moduleConfigs
      const hostnameConfig = db
        .select()
        .from(moduleConfigs)
        .where(eq(moduleConfigs.moduleId, 'test-caddy'))
        .where(eq(moduleConfigs.key, 'hostname'))
        .get();
      expect(hostnameConfig?.value).toBe('www');

      const zoneConfig = db
        .select()
        .from(moduleConfigs)
        .where(eq(moduleConfigs.moduleId, 'test-caddy'))
        .where(eq(moduleConfigs.key, 'zone'))
        .get();
      expect(zoneConfig?.value).toBe('dmz');
    });

    test('should auto-assign hostname and zone for auth capability', async () => {
      const manifest: ModuleManifest = {
        id: 'test-auth',
        name: 'Test Auth',
        version: '1.0.0',
        description: 'Test module',
        provides: {
          capabilities: [
            {
              name: 'auth',
              version: '1.0.0',
              data: {},
            },
          ],
        },
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'secure',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-auth',
          name: 'Test Auth',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/auth',
        })
        .run();

      const context = await buildResolutionContext('test-auth', db);

      expect(context.selfConfig.hostname).toBe('auth');
      expect(context.selfConfig.zone).toBe('secure');
    });

    test('should respect explicit hostname override', async () => {
      const manifest: ModuleManifest = {
        id: 'test-web-override',
        name: 'Test Web Override',
        version: '1.0.0',
        description: 'Test module',
        provides: {
          capabilities: [
            {
              name: 'public_web',
              version: '1.0.0',
              data: {},
            },
          ],
        },
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-web-override',
          name: 'Test Web Override',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/web-override',
        })
        .run();

      // Set explicit hostname BEFORE generation
      db.insert(moduleConfigs)
        .values({
          moduleId: 'test-web-override',
          key: 'hostname',
          value: 'custom-web',
        })
        .run();

      const context = await buildResolutionContext('test-web-override', db);

      // Should use explicit hostname, not auto-assigned
      expect(context.selfConfig.hostname).toBe('custom-web');
      expect(context.selfConfig.zone).toBe('dmz');
    });

    test('should fail when well-known capability already provided by another module', async () => {
      // First module with public_web (already imported)
      db.insert(capabilities)
        .values({
          moduleId: 'test-caddy',
          capabilityName: 'public_web',
          version: '1.0.0',
          data: {},
        })
        .run();

      // Second module also tries to provide public_web (Nginx)
      const manifest: ModuleManifest = {
        id: 'test-nginx',
        name: 'Test Nginx',
        version: '1.0.0',
        description: 'Nginx reverse proxy',
        provides: {
          capabilities: [
            {
              name: 'public_web',
              version: '1.0.0',
              data: {},
            },
          ],
        },
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      // Should fail at import time with capability conflict
      const error = await validateWellKnownCapabilities(manifest, db);
      expect(error).toBeTruthy();
      expect(error).toMatch(
        /well-known capability 'public_web' is already provided by module 'test-caddy'/i,
      );
    });

    test('should fail when module zone conflicts with capability requirement', async () => {
      const manifest: ModuleManifest = {
        id: 'test-auth-wrong-zone',
        name: 'Test Auth Wrong Zone',
        version: '1.0.0',
        description: 'Test module',
        provides: {
          capabilities: [
            {
              name: 'auth',
              version: '1.0.0',
              data: {},
            },
          ],
        },
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz', // Wrong zone! auth requires secure
          },
        },
      };

      // Should fail at import time with zone enforcement error
      const error = await validateWellKnownCapabilities(manifest, db);
      expect(error).toBeTruthy();
      expect(error).toMatch(/requires zone='secure'/i);
    });

    test('should skip assignment for non-well-known capabilities', async () => {
      const manifest: ModuleManifest = {
        id: 'test-custom',
        name: 'Test Custom',
        version: '1.0.0',
        description: 'Test module',
        provides: {
          capabilities: [
            {
              name: 'custom_capability',
              version: '1.0.0',
              data: {},
            },
          ],
        },
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'app',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-custom',
          name: 'Test Custom',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/custom',
        })
        .run();

      const context = await buildResolutionContext('test-custom', db);

      // Should NOT auto-assign hostname (not well-known)
      expect(context.selfConfig.hostname).toBeUndefined();
      // Zone comes from manifest
      expect(context.selfConfig.zone).toBe('app');
    });
  });

  describe('IPAM Auto-Allocation', () => {
    test('should auto-allocate vmid and container_ip for new module', async () => {
      const manifest: ModuleManifest = {
        id: 'test-ipam',
        name: 'Test IPAM',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-ipam',
          name: 'Test IPAM',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/ipam',
        })
        .run();

      const context = await buildResolutionContext('test-ipam', db);

      // Should have allocated vmid and IP
      expect(context.selfConfig.vmid).toBeDefined();
      expect(Number.parseInt(context.selfConfig.vmid as string)).toBeGreaterThanOrEqual(2100);
      expect(context.selfConfig.container_ip).toBeDefined();
      expect(context.selfConfig.container_ip).toMatch(/^10\.0\.10\.\d+\/24$/);

      // Verify stored in ipAllocations
      const allocation = db
        .select()
        .from(ipAllocations)
        .where(eq(ipAllocations.moduleId, 'test-ipam'))
        .get();
      expect(allocation).toBeDefined();
      expect(allocation?.vmid).toBe(Number.parseInt(context.selfConfig.vmid as string));
    });

    test('should allocate sequential vmids and IPs for multiple modules', async () => {
      const manifest1: ModuleManifest = {
        id: 'test-seq1',
        name: 'Test Seq 1',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      const manifest2: ModuleManifest = {
        id: 'test-seq2',
        name: 'Test Seq 2',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values([
          {
            id: 'test-seq1',
            name: 'Test Seq 1',
            version: '1.0.0',
            manifestData: manifest1,
            sourcePath: '/test/seq1',
          },
          {
            id: 'test-seq2',
            name: 'Test Seq 2',
            version: '1.0.0',
            manifestData: manifest2,
            sourcePath: '/test/seq2',
          },
        ])
        .run();

      const context1 = await buildResolutionContext('test-seq1', db);
      const context2 = await buildResolutionContext('test-seq2', db);

      // VMIDs should be sequential
      const vmid1 = Number.parseInt(context1.selfConfig.vmid as string);
      const vmid2 = Number.parseInt(context2.selfConfig.vmid as string);
      expect(vmid2).toBe(vmid1 + 1);

      // IPs should be sequential
      const ip1 = (context1.selfConfig.container_ip as string).split('/')[0];
      const ip2 = (context2.selfConfig.container_ip as string).split('/')[0];
      const lastOctet1 = Number.parseInt(ip1.split('.')[3]);
      const lastOctet2 = Number.parseInt(ip2.split('.')[3]);
      expect(lastOctet2).toBe(lastOctet1 + 1);
    });

    test('should reuse existing allocation on regeneration (idempotent)', async () => {
      const manifest: ModuleManifest = {
        id: 'test-idempotent',
        name: 'Test Idempotent',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-idempotent',
          name: 'Test Idempotent',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/idempotent',
        })
        .run();

      // First generation
      const context1 = await buildResolutionContext('test-idempotent', db);
      const vmid1 = context1.selfConfig.vmid;
      const ip1 = context1.selfConfig.container_ip;

      // Second generation (should reuse same allocation)
      const context2 = await buildResolutionContext('test-idempotent', db);
      const vmid2 = context2.selfConfig.vmid;
      const ip2 = context2.selfConfig.container_ip;

      expect(vmid2).toBe(vmid1);
      expect(ip2).toBe(ip1);

      // Should still only have one allocation record
      const allocations = db
        .select()
        .from(ipAllocations)
        .where(eq(ipAllocations.moduleId, 'test-idempotent'))
        .all();
      expect(allocations).toHaveLength(1);
    });

    test('should skip IPAM allocation when values already configured', async () => {
      const manifest: ModuleManifest = {
        id: 'test-manual',
        name: 'Test Manual',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-manual',
          name: 'Test Manual',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/manual',
        })
        .run();

      // Manually configure vmid and IP BEFORE generation
      db.insert(moduleConfigs)
        .values([
          {
            moduleId: 'test-manual',
            key: 'vmid',
            value: '9999',
          },
          {
            moduleId: 'test-manual',
            key: 'container_ip',
            value: '10.0.10.99/24',
          },
        ])
        .run();

      const context = await buildResolutionContext('test-manual', db);

      // Should use manual config, not auto-allocate
      expect(context.selfConfig.vmid).toBe('9999');
      expect(context.selfConfig.container_ip).toBe('10.0.10.99/24');

      // Should NOT have created IPAM allocation
      const allocation = db
        .select()
        .from(ipAllocations)
        .where(eq(ipAllocations.moduleId, 'test-manual'))
        .get();
      expect(allocation).toBeUndefined();
    });

    test('should skip IPAM for VPS modules (no container_ip)', async () => {
      const manifest: ModuleManifest = {
        id: 'test-vps',
        name: 'Test VPS',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [{ name: 'vps_ip', type: 'string', required: true, source: 'user' }],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'external',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-vps',
          name: 'Test VPS',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/vps',
        })
        .run();

      // Set VPS IP manually
      db.insert(moduleConfigs)
        .values({
          moduleId: 'test-vps',
          key: 'vps_ip',
          value: '203.0.113.10',
        })
        .run();

      const context = await buildResolutionContext('test-vps', db);

      // Should have vps_ip, no vmid or container_ip
      expect(context.selfConfig.vps_ip).toBe('203.0.113.10');
      expect(context.selfConfig.vmid).toBeUndefined();
      expect(context.selfConfig.container_ip).toBeUndefined();

      // Should NOT have IPAM allocation
      const allocation = db
        .select()
        .from(ipAllocations)
        .where(eq(ipAllocations.moduleId, 'test-vps'))
        .get();
      expect(allocation).toBeUndefined();
    });
  });

  describe('VM Resource Defaults', () => {
    test('should auto-apply VM resource defaults from manifest', async () => {
      const manifest: ModuleManifest = {
        id: 'test-resources',
        name: 'Test Resources',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            cpu: 2,
            memory: 2048,
            disk: 20,
            storage: 'datacenter',
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-resources',
          name: 'Test Resources',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/resources',
        })
        .run();

      const context = await buildResolutionContext('test-resources', db);

      // Should have auto-applied resource defaults
      expect(context.selfConfig.cores).toBe('2'); // cpu → cores
      expect(context.selfConfig.memory).toBe('2048');
      expect(context.selfConfig.disk).toBe('20');
      expect(context.selfConfig.storage).toBe('datacenter');
    });

    test('should respect user overrides for VM resources', async () => {
      const manifest: ModuleManifest = {
        id: 'test-resource-override',
        name: 'Test Resource Override',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            cpu: 2,
            memory: 2048,
            disk: 20,
            storage: 'datacenter',
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-resource-override',
          name: 'Test Resource Override',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/resource-override',
        })
        .run();

      // Manually override memory BEFORE generation
      db.insert(moduleConfigs)
        .values({
          moduleId: 'test-resource-override',
          key: 'memory',
          value: '4096',
        })
        .run();

      const context = await buildResolutionContext('test-resource-override', db);

      // Should use override for memory, defaults for others
      expect(context.selfConfig.cores).toBe('2');
      expect(context.selfConfig.memory).toBe('4096'); // Override
      expect(context.selfConfig.disk).toBe('20');
      expect(context.selfConfig.storage).toBe('datacenter');
    });

    test('should handle modules without resources.vm section', async () => {
      const manifest: ModuleManifest = {
        id: 'test-no-resources',
        name: 'Test No Resources',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
      };

      db.insert(modules)
        .values({
          id: 'test-no-resources',
          name: 'Test No Resources',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/no-resources',
        })
        .run();

      // Should not throw, just skip resource defaults
      const context = await buildResolutionContext('test-no-resources', db);

      expect(context.selfConfig.cores).toBeUndefined();
      expect(context.selfConfig.memory).toBeUndefined();
      expect(context.selfConfig.disk).toBeUndefined();
      expect(context.selfConfig.storage).toBeUndefined();
    });
  });

  describe('Zone-Based Networking', () => {
    test('should auto-derive network config from dmz zone', async () => {
      const manifest: ModuleManifest = {
        id: 'test-dmz-network',
        name: 'Test DMZ Network',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-dmz-network',
          name: 'Test DMZ Network',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/dmz-network',
        })
        .run();

      const context = await buildResolutionContext('test-dmz-network', db);

      // Should have auto-derived network config from dmz zone
      expect(context.selfConfig.gateway).toBe('10.0.10.1');
      expect(context.selfConfig.vlan).toBe('10');
      expect(context.selfConfig.subnet).toBe('10.0.10.0/24');
      // Note: bridge is system-level config (network.bridge), not module-level
    });

    test('should auto-derive network config from app zone', async () => {
      const manifest: ModuleManifest = {
        id: 'test-app-network',
        name: 'Test App Network',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'app',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-app-network',
          name: 'Test App Network',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/app-network',
        })
        .run();

      const context = await buildResolutionContext('test-app-network', db);

      expect(context.selfConfig.gateway).toBe('10.0.20.1');
      expect(context.selfConfig.vlan).toBe('20');
      expect(context.selfConfig.subnet).toBe('10.0.20.0/24');
    });

    test('should auto-derive network config from secure zone', async () => {
      const manifest: ModuleManifest = {
        id: 'test-secure-network',
        name: 'Test Secure Network',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'secure',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-secure-network',
          name: 'Test Secure Network',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/secure-network',
        })
        .run();

      const context = await buildResolutionContext('test-secure-network', db);

      expect(context.selfConfig.gateway).toBe('10.0.30.1');
      expect(context.selfConfig.vlan).toBe('30');
      expect(context.selfConfig.subnet).toBe('10.0.30.0/24');
    });

    test('should respect user overrides for network fields', async () => {
      const manifest: ModuleManifest = {
        id: 'test-network-override',
        name: 'Test Network Override',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-network-override',
          name: 'Test Network Override',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/network-override',
        })
        .run();

      // Manually override gateway BEFORE generation
      db.insert(moduleConfigs)
        .values({
          moduleId: 'test-network-override',
          key: 'gateway',
          value: '10.0.10.254',
        })
        .run();

      const context = await buildResolutionContext('test-network-override', db);

      // Should use override for gateway, defaults for others
      expect(context.selfConfig.gateway).toBe('10.0.10.254'); // Override
      expect(context.selfConfig.vlan).toBe('10');
      expect(context.selfConfig.subnet).toBe('10.0.10.0/24');
    });

    test('should skip zone-based networking for external zone', async () => {
      const manifest: ModuleManifest = {
        id: 'test-external-network',
        name: 'Test External Network',
        version: '1.0.0',
        description: 'Test module',
        variables: {
          owns: [{ name: 'vps_ip', type: 'string', required: true, source: 'user' }],
        },
        requires: {
          capabilities: [],
          machine: {
            zone: 'external',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-external-network',
          name: 'Test External Network',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/external-network',
        })
        .run();

      db.insert(moduleConfigs)
        .values({
          moduleId: 'test-external-network',
          key: 'vps_ip',
          value: '203.0.113.10',
        })
        .run();

      const context = await buildResolutionContext('test-external-network', db);

      // Should NOT auto-derive network config for external zone
      expect(context.selfConfig.gateway).toBeUndefined();
      expect(context.selfConfig.vlan).toBeUndefined();
      expect(context.selfConfig.subnet).toBeUndefined();
    });
  });

  describe('Complete Zero-Config Workflow', () => {
    test('should auto-configure complete module with well-known capability', async () => {
      const manifest: ModuleManifest = {
        id: 'test-complete',
        name: 'Test Complete',
        version: '1.0.0',
        description: 'Test complete zero-config module',
        provides: {
          capabilities: [
            {
              name: 'public_web',
              version: '1.0.0',
              data: {},
            },
          ],
        },
        variables: {
          owns: [
            { name: 'vmid', type: 'integer', required: true, source: 'user' },
            { name: 'container_ip', type: 'string', required: true, source: 'user' },
            { name: 'domain', type: 'string', required: true, source: 'user' },
          ],
        },
        requires: {
          capabilities: [],
          machine: {
            cpu: 2,
            memory: 2048,
            disk: 20,
            storage: 'datacenter',
            zone: 'dmz',
          },
        },
      };

      db.insert(modules)
        .values({
          id: 'test-complete',
          name: 'Test Complete',
          version: '1.0.0',
          manifestData: manifest,
          sourcePath: '/test/complete',
        })
        .run();

      // Only set app-specific config (domain)
      db.insert(moduleConfigs)
        .values({
          moduleId: 'test-complete',
          key: 'domain',
          value: 'example.com',
        })
        .run();

      const context = await buildResolutionContext('test-complete', db);

      // Well-known capability auto-assignment
      expect(context.selfConfig.hostname).toBe('www');
      expect(context.selfConfig.zone).toBe('dmz');

      // IPAM auto-allocation
      expect(context.selfConfig.vmid).toBeDefined();
      expect(Number.parseInt(context.selfConfig.vmid as string)).toBeGreaterThanOrEqual(2100);
      expect(context.selfConfig.container_ip).toBeDefined();
      expect(context.selfConfig.container_ip).toMatch(/^10\.0\.10\.\d+\/24$/);

      // VM resource defaults
      expect(context.selfConfig.cores).toBe('2');
      expect(context.selfConfig.memory).toBe('2048');
      expect(context.selfConfig.disk).toBe('20');
      expect(context.selfConfig.storage).toBe('datacenter');

      // Zone-based networking
      expect(context.selfConfig.gateway).toBe('10.0.10.1');
      expect(context.selfConfig.vlan).toBe('10');
      expect(context.selfConfig.subnet).toBe('10.0.10.0/24');

      // App-specific config (user-provided)
      expect(context.selfConfig.domain).toBe('example.com');
    });
  });
});
