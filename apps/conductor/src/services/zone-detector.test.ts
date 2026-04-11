/**
 * Tests for zone detector
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDb, createDbClient } from '../db/client';
import { runMigrations } from '../db/migrate';
import { systemConfig } from '../db/schema';
import { detectZoneFromIp, isValidIp } from './zone-detector';

describe('zone-detector', () => {
  let testDbPath: string;
  let testDir: string;

  beforeEach(async () => {
    // Create temp directory for test database
    testDir = mkdtempSync(join(tmpdir(), 'conductor-test-'));
    testDbPath = join(testDir, 'test.db');

    // Set environment variable for database path
    process.env.CONDUCTOR_DB_PATH = testDbPath;

    // Initialize database and run migrations
    await runMigrations(testDbPath);

    // Insert test network configuration
    const db = createDbClient({ path: testDbPath });
    await db.insert(systemConfig).values([
      { key: 'network.internal.subnet', value: '192.168.0.0/24' },
      { key: 'network.dmz.subnet', value: '10.0.10.0/24' },
      { key: 'network.app.subnet', value: '10.0.20.0/24' },
      { key: 'network.secure.subnet', value: '10.0.30.0/24' },
    ]);
  });

  afterEach(() => {
    // Close database connection
    closeDb();

    // Clean up test directory
    if (testDir) {
      rmSync(testDir, { recursive: true, force: true });
    }

    // Clear environment variables
    process.env.CONDUCTOR_DB_PATH = undefined;
  });

  describe('detectZoneFromIp', () => {
    it('detects internal zone', async () => {
      const zone = await detectZoneFromIp('192.168.0.100');
      expect(zone).toBe('internal');
    });

    it('detects dmz zone', async () => {
      const zone = await detectZoneFromIp('10.0.10.50');
      expect(zone).toBe('dmz');
    });

    it('detects app zone', async () => {
      const zone = await detectZoneFromIp('10.0.20.100');
      expect(zone).toBe('app');
    });

    it('detects secure zone', async () => {
      const zone = await detectZoneFromIp('10.0.30.25');
      expect(zone).toBe('secure');
    });

    it('returns external for non-matching IP', async () => {
      const zone = await detectZoneFromIp('167.99.123.45');
      expect(zone).toBe('external');
    });

    it('matches first IP in subnet', async () => {
      const zone = await detectZoneFromIp('192.168.0.1');
      expect(zone).toBe('internal');
    });

    it('matches last IP in subnet', async () => {
      const zone = await detectZoneFromIp('192.168.0.254');
      expect(zone).toBe('internal');
    });

    it('does not match IP outside subnet', async () => {
      const zone = await detectZoneFromIp('192.168.1.100');
      expect(zone).toBe('external');
    });
  });

  describe('isValidIp', () => {
    it('validates correct IPv4 addresses', () => {
      expect(isValidIp('192.168.1.1')).toBe(true);
      expect(isValidIp('10.0.0.1')).toBe(true);
      expect(isValidIp('255.255.255.255')).toBe(true);
      expect(isValidIp('0.0.0.0')).toBe(true);
    });

    it('rejects invalid IPv4 addresses', () => {
      expect(isValidIp('192.168.1.256')).toBe(false); // Number > 255
      expect(isValidIp('192.168.1')).toBe(false); // Too few octets
      expect(isValidIp('192.168.1.1.1')).toBe(false); // Too many octets
      expect(isValidIp('not.an.ip.address')).toBe(false); // Non-numeric
      expect(isValidIp('')).toBe(false); // Empty string
    });
  });
});
