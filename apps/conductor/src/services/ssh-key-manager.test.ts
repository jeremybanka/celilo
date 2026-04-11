/**
 * Tests for SSH key manager
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDb } from '../db/client';
import { runMigrations } from '../db/migrate';
import { addMachine } from './machine-pool';
import {
  ManagedSshKey,
  cleanupTemporarySshKeys,
  deleteTemporarySshKey,
  writeTemporarySshKey,
} from './ssh-key-manager';

describe('ssh-key-manager', () => {
  let testDbPath: string;
  let testDir: string;
  let dataDir: string;

  beforeEach(async () => {
    // Create temp directory for test database and data
    testDir = mkdtempSync(join(tmpdir(), 'conductor-test-'));
    testDbPath = join(testDir, 'test.db');
    dataDir = join(testDir, 'data');

    // Set environment variables
    process.env.CONDUCTOR_DB_PATH = testDbPath;
    process.env.CONDUCTOR_DATA_DIR = dataDir;

    // Initialize database and run migrations
    await runMigrations(testDbPath);

    // Create a dummy master key for encryption
    const masterKeyPath = join(dataDir, 'master.key');
    process.env.CONDUCTOR_MASTER_KEY_PATH = masterKeyPath;
    const fs = await import('node:fs/promises');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(masterKeyPath, 'a'.repeat(64), 'utf8');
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
    process.env.CONDUCTOR_DATA_DIR = undefined;
    process.env.CONDUCTOR_MASTER_KEY_PATH = undefined;
  });

  describe('writeTemporarySshKey', () => {
    it('creates temp directory and writes key file', async () => {
      const machine = await addMachine({
        hostname: 'test-machine',
        zone: 'internal',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKey: 'test-ssh-key-content',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const keyPath = await writeTemporarySshKey(machine.id);

      // Check file exists
      expect(existsSync(keyPath)).toBe(true);

      // Check file content is decrypted
      const content = readFileSync(keyPath, 'utf8');
      expect(content).toBe('test-ssh-key-content');

      // Check file permissions (should be 0o600)
      const stats = statSync(keyPath);
      const mode = stats.mode & 0o777;
      expect(mode).toBe(0o600);
    });

    it('returns correct temp key path', async () => {
      const machine = await addMachine({
        hostname: 'test-machine',
        zone: 'internal',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKey: 'test-ssh-key-content',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const keyPath = await writeTemporarySshKey(machine.id);

      expect(keyPath).toContain('tmp/ansible-keys');
      expect(keyPath).toContain(`machine-${machine.id}.key`);
    });
  });

  describe('deleteTemporarySshKey', () => {
    it('removes temp key file', async () => {
      const machine = await addMachine({
        hostname: 'test-machine',
        zone: 'internal',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKey: 'test-ssh-key-content',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const keyPath = await writeTemporarySshKey(machine.id);
      expect(existsSync(keyPath)).toBe(true);

      deleteTemporarySshKey(machine.id);
      expect(existsSync(keyPath)).toBe(false);
    });

    it('does not throw if key file does not exist', () => {
      expect(() => deleteTemporarySshKey('non-existent-machine')).not.toThrow();
    });
  });

  describe('cleanupTemporarySshKeys', () => {
    it('removes all temp key files', async () => {
      const machine1 = await addMachine({
        hostname: 'machine1',
        zone: 'internal',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKey: 'key1',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const machine2 = await addMachine({
        hostname: 'machine2',
        zone: 'internal',
        ipAddress: '192.168.1.101',
        sshUser: 'root',
        sshKey: 'key2',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const keyPath1 = await writeTemporarySshKey(machine1.id);
      const keyPath2 = await writeTemporarySshKey(machine2.id);

      expect(existsSync(keyPath1)).toBe(true);
      expect(existsSync(keyPath2)).toBe(true);

      cleanupTemporarySshKeys();

      expect(existsSync(keyPath1)).toBe(false);
      expect(existsSync(keyPath2)).toBe(false);
    });

    it('does not throw if temp directory does not exist', () => {
      expect(() => cleanupTemporarySshKeys()).not.toThrow();
    });
  });

  describe('ManagedSshKey', () => {
    it('writes key and provides path', async () => {
      const machine = await addMachine({
        hostname: 'test-machine',
        zone: 'internal',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKey: 'test-key',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const managedKey = new ManagedSshKey(machine.id);
      const keyPath = await managedKey.write();

      expect(existsSync(keyPath)).toBe(true);
      expect(managedKey.getPath()).toBe(keyPath);
    });

    it('cleans up key file', async () => {
      const machine = await addMachine({
        hostname: 'test-machine',
        zone: 'internal',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKey: 'test-key',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const managedKey = new ManagedSshKey(machine.id);
      const keyPath = await managedKey.write();

      expect(existsSync(keyPath)).toBe(true);

      managedKey.cleanup();
      expect(existsSync(keyPath)).toBe(false);
    });

    it('use() method handles automatic cleanup', async () => {
      const machine = await addMachine({
        hostname: 'test-machine',
        zone: 'internal',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKey: 'test-key',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const managedKey = new ManagedSshKey(machine.id);
      let capturedPath: string | null = null;

      await managedKey.use(async (keyPath) => {
        capturedPath = keyPath;
        expect(existsSync(keyPath)).toBe(true);
      });

      // Key should be cleaned up after callback
      expect(capturedPath).not.toBeNull();
      // biome-ignore lint/style/noNonNullAssertion: checked with not.toBeNull() above
      expect(existsSync(capturedPath!)).toBe(false);
    });

    it('use() method cleans up even if callback throws', async () => {
      const machine = await addMachine({
        hostname: 'test-machine',
        zone: 'internal',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKey: 'test-key',
        hardware: { cpu_cores: 2, memory_mb: 2048, disk_gb: 20 },
        role: 'host',
        interfaces: [],
        assignedModuleIds: [],
      });

      const managedKey = new ManagedSshKey(machine.id);
      let capturedPath: string | null = null;

      await expect(
        managedKey.use(async (keyPath) => {
          capturedPath = keyPath;
          throw new Error('Test error');
        }),
      ).rejects.toThrow('Test error');

      // Key should still be cleaned up despite error
      expect(capturedPath).not.toBeNull();
      // biome-ignore lint/style/noNonNullAssertion: checked with not.toBeNull() above
      expect(existsSync(capturedPath!)).toBe(false);
    });

    it('throws if getPath() called before write()', () => {
      const managedKey = new ManagedSshKey('test-machine-id');

      expect(() => managedKey.getPath()).toThrow('SSH key not written yet');
    });
  });
});
