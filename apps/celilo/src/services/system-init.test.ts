/**
 * Tests for System Initialization Service
 */

import { beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { systemConfig } from '../db/schema';
import { setupTestDatabase } from '../test-utils/database';
import {
  autoDetectSSHKey,
  getDefaultConfiguration,
  initializeSystem,
  isSystemInitialized,
} from './system-init';

describe('System Init Service', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await setupTestDatabase();
  });

  describe('getDefaultConfiguration', () => {
    test('returns all default values from schema', async () => {
      const defaults = await getDefaultConfiguration();

      expect(defaults['network.bridge']).toBe('vmbr0');
      expect(defaults['network.dmz.subnet']).toBe('10.0.10.0/24');
      expect(defaults['network.dmz.vlan']).toBe(10);
      // primary_domain was removed from system config in MANIFEST_V2 D9.
      expect(defaults.primary_domain).toBeUndefined();
    });
  });

  describe('autoDetectSSHKey', () => {
    test('returns null or string', () => {
      const key = autoDetectSSHKey();

      // Either null (no key found) or a non-empty string
      if (key !== null) {
        expect(typeof key).toBe('string');
        expect(key.length).toBeGreaterThan(0);
      }
    });
  });

  describe('initializeSystem', () => {
    test('creates all default configuration', () => {
      const config = initializeSystem(db);

      expect(config).toBeDefined();
      expect(typeof config).toBe('object');

      // Verify base values were created
      const networkBridge = db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.key, 'network.bridge'))
        .get();

      expect(networkBridge?.value).toBe('vmbr0');
    });

    test('computes gateway IPs from subnets', () => {
      initializeSystem(db);

      // Check DMZ gateway was computed
      const dmzGateway = db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.key, 'network.dmz.gateway'))
        .get();

      expect(dmzGateway?.value).toBe('10.0.10.1');

      // Check app gateway was computed
      const appGateway = db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.key, 'network.app.gateway'))
        .get();

      expect(appGateway?.value).toBe('10.0.20.1');
    });

    test('applies overrides instead of defaults', () => {
      initializeSystem(db, {
        primary_domain: 'custom.com',
        'network.dmz.subnet': '192.168.10.0/24',
      });

      // Verify override was applied
      const domain = db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.key, 'primary_domain'))
        .get();

      expect(domain?.value).toBe('custom.com');

      // Verify computed gateway uses custom subnet
      const dmzGateway = db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.key, 'network.dmz.gateway'))
        .get();

      expect(dmzGateway?.value).toBe('192.168.10.1');
    });

    test('includes SSH key if auto-detected', () => {
      const config = initializeSystem(db);

      const detectedKey = autoDetectSSHKey();
      if (detectedKey) {
        expect(config['ssh.public_key']).toBe(detectedKey);

        const sshKey = db
          .select()
          .from(systemConfig)
          .where(eq(systemConfig.key, 'ssh.public_key'))
          .get();

        expect(sshKey?.value).toBe(detectedKey);
      }
    });
  });

  describe('isSystemInitialized', () => {
    test('returns false for empty database', () => {
      const initialized = isSystemInitialized(db);
      expect(initialized).toBe(false);
    });

    test('returns true after initialization', () => {
      initializeSystem(db);

      const initialized = isSystemInitialized(db);
      expect(initialized).toBe(true);
    });

    test('returns true with partial configuration', async () => {
      // Critical keys are network.dmz.subnet and ssh.public_key (2 of 2 after
      // primary_domain was removed in D9).
      db.insert(systemConfig).values({ key: 'network.dmz.subnet', value: '10.0.0.0/24' }).run();
      db.insert(systemConfig).values({ key: 'ssh.public_key', value: 'ssh-rsa AAAA...' }).run();

      const initialized = isSystemInitialized(db);
      expect(initialized).toBe(true);
    });
  });
});
