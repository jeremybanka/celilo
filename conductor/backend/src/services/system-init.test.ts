/**
 * Tests for System Initialization Service
 */

import { eq } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { beforeEach, describe, expect, test } from 'vitest';
import { systemConfig } from '../db/schema';
import { setupTestDatabase } from '../test-utils/database';
import {
  autoDetectSSHKey,
  getDefaultConfiguration,
  initializeSystem,
  isSystemInitialized,
} from './system-init';

describe('System Init Service', () => {
  let db: BunSQLiteDatabase;

  beforeEach(async () => {
    db = await setupTestDatabase();
  });

  describe('getDefaultConfiguration', () => {
    test('returns all default values from schema', async () => {
      const defaults = await getDefaultConfiguration();

      expect(defaults['proxmox.api_url']).toBe('https://proxmox.local:8006/api2/json');
      expect(defaults['network.dmz.subnet']).toBe('10.0.10.0/24');
      expect(defaults['network.dmz.vlan']).toBe(10);
      expect(defaults.primary_domain).toBe('homelab.local');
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
      const proxmoxUrl = db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.key, 'proxmox.api_url'))
        .get();

      expect(proxmoxUrl?.value).toBe('https://proxmox.local:8006/api2/json');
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
      // Insert 2 of 3 critical keys (network.dmz.subnet, ssh.public_key, primary_domain)
      db.insert(systemConfig).values({ key: 'network.dmz.subnet', value: '10.0.0.0/24' }).run();

      db.insert(systemConfig).values({ key: 'primary_domain', value: 'homelab.local' }).run();

      const initialized = isSystemInitialized(db);
      expect(initialized).toBe(true);
    });
  });
});
