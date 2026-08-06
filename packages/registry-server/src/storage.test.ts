import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IndexEntry } from './storage';
import { RegistryStorage } from './storage';

let dataDir: string;
let storage: RegistryStorage;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'celilo-registry-test-'));
  storage = new RegistryStorage(dataDir);
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

// ── indexPath ─────────────────────────────────────────────────────────────────

describe('RegistryStorage.indexPath', () => {
  test('1-char name → index/1/{name}', () => {
    expect(storage.indexPath('a')).toBe(join(dataDir, 'index', '1', 'a'));
  });

  test('2-char name → index/2/{name}', () => {
    expect(storage.indexPath('ab')).toBe(join(dataDir, 'index', '2', 'ab'));
  });

  test('3-char name → index/3/{first2}/{name}', () => {
    expect(storage.indexPath('abc')).toBe(join(dataDir, 'index', '3', 'ab', 'abc'));
  });

  test('4-char name → index/{01}/{23}/{name}', () => {
    expect(storage.indexPath('abcd')).toBe(join(dataDir, 'index', 'ab', 'cd', 'abcd'));
  });

  test('long name uses first 4 chars for directories', () => {
    expect(storage.indexPath('homebridge')).toBe(join(dataDir, 'index', 'ho', 'me', 'homebridge'));
  });

  test('real module names produce expected paths', () => {
    expect(storage.indexPath('caddy')).toBe(join(dataDir, 'index', 'ca', 'dd', 'caddy'));
    expect(storage.indexPath('celilo-registry')).toBe(
      join(dataDir, 'index', 'ce', 'li', 'celilo-registry'),
    );
  });
});

// ── readIndex / appendIndex ───────────────────────────────────────────────────

describe('RegistryStorage index read/write', () => {
  function entry(vers: string, yanked = false): IndexEntry {
    return { name: 'homebridge', vers, deps: [], cksum: 'abc123', yanked };
  }

  test('readIndex returns empty array for unknown module', () => {
    expect(storage.readIndex('nonexistent')).toEqual([]);
  });

  test('appendIndex then readIndex round-trips entries', () => {
    storage.appendIndex(entry('1.0.0+1'));
    storage.appendIndex(entry('1.0.0+2'));
    const result = storage.readIndex('homebridge');
    expect(result).toHaveLength(2);
    expect(result[0].vers).toBe('1.0.0+1');
    expect(result[1].vers).toBe('1.0.0+2');
  });

  test('updateIndex replaces all entries', () => {
    storage.appendIndex(entry('1.0.0+1'));
    storage.appendIndex(entry('1.0.0+2'));
    storage.updateIndex('homebridge', [entry('1.0.0+2', true), entry('1.0.0+3')]);
    const result = storage.readIndex('homebridge');
    expect(result).toHaveLength(2);
    expect(result[0].yanked).toBe(true);
    expect(result[1].vers).toBe('1.0.0+3');
  });

  test('appendIndex creates parent directories', () => {
    storage.appendIndex(entry('1.0.0+1'));
    expect(existsSync(storage.indexPath('homebridge'))).toBe(true);
  });
});

// ── storePackage / readPackage ────────────────────────────────────────────────

describe('RegistryStorage package store/read', () => {
  test('storePackage returns sha256 hex', () => {
    const data = Buffer.from('fake netapp bytes');
    const cksum = storage.storePackage('homebridge', '1.0.0+1', data);
    expect(cksum).toMatch(/^[0-9a-f]{64}$/);
  });

  test('packageExists returns false before store, true after', () => {
    expect(storage.packageExists('homebridge', '1.0.0+1')).toBe(false);
    storage.storePackage('homebridge', '1.0.0+1', Buffer.from('data'));
    expect(storage.packageExists('homebridge', '1.0.0+1')).toBe(true);
  });

  test('readPackage returns stored bytes', () => {
    const data = Buffer.from('fake netapp bytes');
    storage.storePackage('homebridge', '1.0.0+1', data);
    const result = storage.readPackage('homebridge', '1.0.0+1');
    expect(result?.toString()).toBe('fake netapp bytes');
  });

  test('readPackage returns null for missing version', () => {
    expect(storage.readPackage('homebridge', '9.9.9+1')).toBeNull();
  });

  test('sha256 is consistent with stored data', () => {
    const data = Buffer.from('deterministic content');
    const cksum = storage.storePackage('homebridge', '1.0.0+1', data);
    expect(cksum).toBe(storage.sha256(data));
  });
});

// ── listModules / getModule ───────────────────────────────────────────────────

describe('RegistryStorage listModules / getModule', () => {
  test('listModules returns empty when no modules stored', () => {
    expect(storage.listModules()).toEqual([]);
  });

  test('listModules returns stored modules with their index entries', () => {
    storage.storePackage('homebridge', '1.0.0+1', Buffer.from('a'));
    storage.appendIndex({
      name: 'homebridge',
      vers: '1.0.0+1',
      deps: [],
      cksum: 'x',
      yanked: false,
    });
    const list = storage.listModules();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('homebridge');
    expect(list[0].versions).toHaveLength(1);
  });

  test('getModule returns null for unknown module', () => {
    expect(storage.getModule('nonexistent')).toBeNull();
  });

  test('getModule returns module with versions when index has entries', () => {
    storage.appendIndex({ name: 'caddy', vers: '2.0.0+1', deps: [], cksum: 'y', yanked: false });
    const mod = storage.getModule('caddy');
    expect(mod?.name).toBe('caddy');
    expect(mod?.versions).toHaveLength(1);
  });
});
