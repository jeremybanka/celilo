import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getDataDir, getDbPath, getMasterKeyPath, getModuleStoragePath } from './paths';

describe('paths configuration', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let _originalPlatform: string;

  beforeEach(() => {
    // Save original environment
    originalEnv = { ...process.env };
    _originalPlatform = process.platform;
  });

  afterEach(() => {
    // Restore original environment
    process.env = originalEnv;
    // Note: Cannot restore process.platform as it's read-only
  });

  describe('getModuleStoragePath', () => {
    it('returns custom path when CONDUCTOR_DATA_DIR is set', () => {
      process.env.CONDUCTOR_DATA_DIR = '/custom/data';
      process.env.ENVIRONMENT = undefined;

      const path = getModuleStoragePath();
      expect(path).toBe('/custom/data/modules');
    });

    it('returns dev path when ENVIRONMENT=dev', () => {
      process.env.CONDUCTOR_DATA_DIR = undefined;
      process.env.ENVIRONMENT = 'dev';

      const path = getModuleStoragePath();
      expect(path).toMatch(/conductor-data\/modules$/);
    });

    it('returns platform-specific path by default', () => {
      process.env.CONDUCTOR_DATA_DIR = undefined;
      process.env.ENVIRONMENT = undefined;

      const path = getModuleStoragePath();

      if (process.platform === 'darwin') {
        expect(path).toMatch(/Library\/Application Support\/conductor\/modules$/);
      } else {
        expect(path).toBe('/var/lib/conductor/modules');
      }
    });

    it('prioritizes CONDUCTOR_DATA_DIR over ENVIRONMENT=dev', () => {
      process.env.CONDUCTOR_DATA_DIR = '/custom/data';
      process.env.ENVIRONMENT = 'dev';

      const path = getModuleStoragePath();
      expect(path).toBe('/custom/data/modules');
    });
  });

  describe('getDataDir', () => {
    it('returns custom path when CONDUCTOR_DATA_DIR is set', () => {
      process.env.CONDUCTOR_DATA_DIR = '/custom/data';
      process.env.ENVIRONMENT = undefined;

      const path = getDataDir();
      expect(path).toBe('/custom/data');
    });

    it('returns dev path when ENVIRONMENT=dev', () => {
      process.env.CONDUCTOR_DATA_DIR = undefined;
      process.env.ENVIRONMENT = 'dev';

      const path = getDataDir();
      expect(path).toMatch(/conductor-data$/);
    });

    it('returns platform-specific path by default', () => {
      process.env.CONDUCTOR_DATA_DIR = undefined;
      process.env.ENVIRONMENT = undefined;

      const path = getDataDir();

      if (process.platform === 'darwin') {
        expect(path).toMatch(/Library\/Application Support\/conductor$/);
      } else {
        expect(path).toBe('/var/lib/conductor');
      }
    });
  });

  describe('getMasterKeyPath', () => {
    it('returns custom path when CONDUCTOR_MASTER_KEY_PATH is set', () => {
      process.env.CONDUCTOR_MASTER_KEY_PATH = '/custom/master.key';

      const path = getMasterKeyPath();
      expect(path).toBe('/custom/master.key');
    });

    it('returns data dir + master.key when CONDUCTOR_MASTER_KEY_PATH not set', () => {
      process.env.CONDUCTOR_MASTER_KEY_PATH = undefined;
      process.env.CONDUCTOR_DATA_DIR = '/custom/data';

      const path = getMasterKeyPath();
      expect(path).toBe('/custom/data/master.key');
    });

    it('uses platform-specific data dir by default', () => {
      process.env.CONDUCTOR_MASTER_KEY_PATH = undefined;
      process.env.CONDUCTOR_DATA_DIR = undefined;
      process.env.ENVIRONMENT = undefined;

      const path = getMasterKeyPath();

      if (process.platform === 'darwin') {
        expect(path).toMatch(/Library\/Application Support\/conductor\/master\.key$/);
      } else {
        expect(path).toBe('/var/lib/conductor/master.key');
      }
    });
  });

  describe('getDbPath', () => {
    it('returns custom path when CONDUCTOR_DB_PATH is set', () => {
      process.env.CONDUCTOR_DB_PATH = '/custom/path/conductor.db';
      process.env.CONDUCTOR_DATA_DIR = undefined;
      process.env.ENVIRONMENT = undefined;

      const path = getDbPath();
      expect(path).toBe('/custom/path/conductor.db');
    });

    it('returns data dir + conductor.db on macOS in production', () => {
      process.env.CONDUCTOR_DB_PATH = undefined;
      process.env.CONDUCTOR_DATA_DIR = undefined;
      process.env.ENVIRONMENT = undefined;

      const path = getDbPath();

      if (process.platform === 'darwin') {
        expect(path).toMatch(/Library\/Application Support\/conductor\/conductor\.db$/);
      } else {
        expect(path).toBe('/var/lib/conductor/conductor.db');
      }
    });

    it('returns conductor-data/conductor.db in development mode', () => {
      process.env.CONDUCTOR_DB_PATH = undefined;
      process.env.CONDUCTOR_DATA_DIR = undefined;
      process.env.ENVIRONMENT = 'dev';

      const path = getDbPath();
      expect(path).toMatch(/conductor-data\/conductor\.db$/);
    });

    it('respects CONDUCTOR_DATA_DIR override', () => {
      process.env.CONDUCTOR_DB_PATH = undefined;
      process.env.CONDUCTOR_DATA_DIR = '/custom/data';
      process.env.ENVIRONMENT = undefined;

      const path = getDbPath();
      expect(path).toBe('/custom/data/conductor.db');
    });

    it('prioritizes CONDUCTOR_DB_PATH over CONDUCTOR_DATA_DIR', () => {
      process.env.CONDUCTOR_DB_PATH = '/explicit/db.db';
      process.env.CONDUCTOR_DATA_DIR = '/custom/data';
      process.env.ENVIRONMENT = undefined;

      const path = getDbPath();
      expect(path).toBe('/explicit/db.db');
    });
  });
});
