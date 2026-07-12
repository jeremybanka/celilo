import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, remoteDest, saveConfig } from '../src/config';

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'celilo-mcp-cfg-'));
  path = join(dir, 'config.json');
  for (const k of [
    'CELILO_MCP_SERVER',
    'CELILO_MCP_USER',
    'CELILO_MCP_RO_KEY',
    'CELILO_MCP_RW_KEY',
  ]) {
    delete process.env[k];
  }
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('loadConfig', () => {
  test('reads the two required items from the file', () => {
    writeFileSync(path, JSON.stringify({ server: 'celilo-mgr', defaultUser: 'peba' }));
    const config = loadConfig(path);
    expect(config.server).toBe('celilo-mgr');
    expect(config.defaultUser).toBe('peba');
    expect(remoteDest(config)).toBe('peba@celilo-mgr');
  });

  test('env overrides the file', () => {
    writeFileSync(path, JSON.stringify({ server: 'old', defaultUser: 'peba' }));
    process.env.CELILO_MCP_SERVER = 'new-host';
    expect(loadConfig(path).server).toBe('new-host');
  });

  test('throws when a required item is missing (fail fast)', () => {
    writeFileSync(path, JSON.stringify({ server: 'celilo-mgr' }));
    expect(() => loadConfig(path)).toThrow();
  });

  test('rejects unknown keys (strict)', () => {
    writeFileSync(
      path,
      JSON.stringify({ server: 's', defaultUser: 'u', port: 2222 }),
    );
    expect(() => loadConfig(path)).toThrow();
  });
});

describe('saveConfig', () => {
  test('round-trips through the file', () => {
    saveConfig(
      { server: 's', defaultUser: 'u', roKeyPath: '/k/ro', rwKeyPath: '/k/rw' },
      path,
    );
    const loaded = loadConfig(path);
    expect(loaded.roKeyPath).toBe('/k/ro');
    expect(loaded.rwKeyPath).toBe('/k/rw');
  });
});
