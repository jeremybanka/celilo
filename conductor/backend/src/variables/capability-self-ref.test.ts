/**
 * Tests for capability data $self: variable resolution (lazy resolution)
 * Verifies that capability data containing unresolved $self: variables
 * gets resolved from the provider plugin's config when requested
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDbClient } from '@/db/client';
import { resolveVariable } from './resolver';
import type { ResolutionContext } from './types';

let testDirs: string[] = [];

afterEach(() => {
  for (const dir of testDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  }
  testDirs = [];
});

describe('Capability data $self: variable resolution', () => {
  test('should lazily resolve $self: variables in capability data', async () => {
    const testDir = mkdtempSync(join(tmpdir(), 'test-cap-self-'));
    testDirs.push(testDir);
    const testDbPath = join(testDir, 'test.db');
    const db = createDbClient({ path: testDbPath });

    // Create provider plugin (dns-external)
    db.$client
      .prepare(
        `INSERT INTO plugins (id, name, version, source_path, state, manifest_data)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'dns-external',
        'DNS External',
        '1.0.0',
        '/tmp/plugins/dns-external',
        'CONFIGURED',
        JSON.stringify({ id: 'dns-external', name: 'DNS External', version: '1.0.0' }),
      );

    // Register capability with unresolved $self: variables
    db.$client
      .prepare(
        `INSERT INTO capabilities (plugin_id, capability_name, version, data)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        'dns-external',
        'dns_external',
        '1.0.0',
        JSON.stringify({
          server: {
            ip: {
              primary: '$self:ip.primary', // Unresolved!
            },
          },
          tsig: {
            key_name: '$self:tsig_key_name', // Unresolved!
          },
        }),
      );

    // Store provider plugin's config
    db.$client
      .prepare(
        `INSERT INTO plugin_configs (plugin_id, key, value)
         VALUES (?, ?, ?), (?, ?, ?)`,
      )
      .run(
        'dns-external',
        'ip.primary',
        '203.0.113.42',
        'dns-external',
        'tsig_key_name',
        'conductor-ddns',
      );

    // Create consumer plugin (caddy)
    db.$client
      .prepare(
        `INSERT INTO plugins (id, name, version, source_path, state, manifest_data)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'caddy',
        'Caddy',
        '1.0.0',
        '/tmp/plugins/caddy',
        'CONFIGURED',
        JSON.stringify({ id: 'caddy', name: 'Caddy', version: '1.0.0' }),
      );

    // Test: Resolve capability variable with lazy $self: resolution
    const context: ResolutionContext = {
      pluginId: 'caddy',
      selfConfig: {},
      systemConfig: {},
      secrets: {},
      systemSecrets: {},
      capabilities: {
        dns_external: {
          server: {
            ip: {
              primary: '$self:ip.primary', // Will be lazily resolved
            },
          },
          tsig: {
            key_name: '$self:tsig_key_name', // Will be lazily resolved
          },
        },
      },
    };

    const result1 = await resolveVariable(
      {
        type: 'capability',
        path: 'dns_external.server.ip.primary',
        raw: '$capability:dns_external.server.ip.primary',
      },
      context,
      db,
    );

    expect(result1.success).toBe(true);
    if (result1.success) {
      expect(result1.value).toBe('203.0.113.42');
    }

    const result2 = await resolveVariable(
      {
        type: 'capability',
        path: 'dns_external.tsig.key_name',
        raw: '$capability:dns_external.tsig.key_name',
      },
      context,
      db,
    );

    expect(result2.success).toBe(true);
    if (result2.success) {
      expect(result2.value).toBe('conductor-ddns');
    }
  });

  test('should error when provider plugin has not configured the required value', async () => {
    const testDir = mkdtempSync(join(tmpdir(), 'test-cap-self-'));
    testDirs.push(testDir);
    const testDbPath = join(testDir, 'test.db');
    const db = createDbClient({ path: testDbPath });

    // Create provider plugin
    db.$client
      .prepare(
        `INSERT INTO plugins (id, name, version, source_path, state, manifest_data)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'dns-external',
        'DNS External',
        '1.0.0',
        '/tmp/plugins/dns-external',
        'CONFIGURED',
        JSON.stringify({ id: 'dns-external', name: 'DNS External', version: '1.0.0' }),
      );

    // Register capability with unresolved variable
    db.$client
      .prepare(
        `INSERT INTO capabilities (plugin_id, capability_name, version, data)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        'dns-external',
        'dns_external',
        '1.0.0',
        JSON.stringify({
          server: { ip: { primary: '$self:ip.primary' } },
        }),
      );

    // Provider plugin config is MISSING the required value

    const context: ResolutionContext = {
      pluginId: 'caddy',
      selfConfig: {},
      systemConfig: {},
      secrets: {},
      systemSecrets: {},
      capabilities: {
        dns_external: {
          server: { ip: { primary: '$self:ip.primary' } },
        },
      },
    };

    const result = await resolveVariable(
      {
        type: 'capability',
        path: 'dns_external.server.ip.primary',
        raw: '$capability:dns_external.server.ip.primary',
      },
      context,
      db,
    );

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("has not configured 'ip.primary'");
    }
  });
});
