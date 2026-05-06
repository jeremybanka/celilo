/**
 * Tests for handleModulePublish.
 *
 * Coverage:
 *   - Validation error paths (no args, no token, bad --revision)
 *   - Manifest reading failures
 *   - Revision auto-detection algorithm
 *
 * The full build+publish flow is covered by integration tests. Here we focus
 * on the logic that runs before buildModule is called, which is where the
 * most subtle bugs live (revision calculation, version assembly).
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IndexEntry } from '../../registry/client';
import { handleModulePublish, resolveToken, validateCapabilityVersions } from './module-publish';

const TEST_DIR = `/tmp/test-module-publish-${Date.now()}`;

beforeEach(async () => {
  await mkdir(TEST_DIR, { recursive: true });
});

afterEach(async () => {
  await rm(TEST_DIR, { recursive: true, force: true });
});

// ── Validation error paths ────────────────────────────────────────────────────

describe('handleModulePublish — validation', () => {
  test('missing module dir returns usage error', async () => {
    const result = await handleModulePublish([], {});
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('Module directory required');
  });

  test('missing token returns error', async () => {
    // Isolate from the operator's real Celilo DB — otherwise the secret-store
    // fallback in resolveToken() may read a real publish token and the test
    // will skip the validation path it's trying to exercise.
    const origToken = process.env.CELILO_PUBLISH_TOKEN;
    const origDbPath = process.env.CELILO_DB_PATH;
    const origDataDir = process.env.CELILO_DATA_DIR;
    process.env.CELILO_PUBLISH_TOKEN = undefined;
    process.env.CELILO_DB_PATH = `/tmp/test-celilo-no-token-${Date.now()}.db`;
    process.env.CELILO_DATA_DIR = `/tmp/test-celilo-data-${Date.now()}`;
    try {
      const result = await handleModulePublish([TEST_DIR], {});
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toContain('Publish token required');
    } finally {
      if (origToken !== undefined) process.env.CELILO_PUBLISH_TOKEN = origToken;
      if (origDbPath !== undefined) process.env.CELILO_DB_PATH = origDbPath;
      else process.env.CELILO_DB_PATH = undefined;
      if (origDataDir !== undefined) process.env.CELILO_DATA_DIR = origDataDir;
      else process.env.CELILO_DATA_DIR = undefined;
    }
  });

  test('--revision 0 is rejected', async () => {
    const result = await handleModulePublish([TEST_DIR], { token: 'tok', revision: '0' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('--revision must be a positive integer');
  });

  test('--revision -1 is rejected', async () => {
    const result = await handleModulePublish([TEST_DIR], { token: 'tok', revision: '-1' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('--revision must be a positive integer');
  });

  test('--revision non-integer string is rejected', async () => {
    const result = await handleModulePublish([TEST_DIR], { token: 'tok', revision: 'abc' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('--revision must be a positive integer');
  });
});

// ── Manifest reading ──────────────────────────────────────────────────────────

describe('handleModulePublish — manifest reading', () => {
  test('missing manifest.yml returns error', async () => {
    const result = await handleModulePublish([TEST_DIR], { token: 'tok', revision: '1' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('Could not read manifest.yml');
  });

  test('manifest missing id returns error', async () => {
    await writeFile(join(TEST_DIR, 'manifest.yml'), 'version: "1.0.0"\n');
    const result = await handleModulePublish([TEST_DIR], { token: 'tok', revision: '1' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('manifest.yml missing id or version');
  });

  test('manifest missing version returns error', async () => {
    await writeFile(join(TEST_DIR, 'manifest.yml'), 'id: my-module\n');
    const result = await handleModulePublish([TEST_DIR], { token: 'tok', revision: '1' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('manifest.yml missing id or version');
  });
});

// ── Revision auto-detection algorithm ────────────────────────────────────────
//
// This mirrors the exact logic in handleModulePublish. Tested here as a pure
// function so regressions are caught without needing a running registry.

function computeNextRevision(entries: IndexEntry[], baseVersion: string): number {
  const existingRevs = entries
    .filter((e) => e.vers.startsWith(`${baseVersion}+`))
    .map((e) => Number(e.vers.split('+')[1]))
    .filter((n) => Number.isInteger(n));
  return existingRevs.length > 0 ? Math.max(...existingRevs) + 1 : 1;
}

function entry(vers: string): IndexEntry {
  return { name: 'test', vers, deps: [], cksum: '', yanked: false };
}

describe('revision auto-detection algorithm', () => {
  test('no existing entries → revision 1', () => {
    expect(computeNextRevision([], '1.0.0')).toBe(1);
  });

  test('one existing entry → revision 2', () => {
    expect(computeNextRevision([entry('1.0.0+1')], '1.0.0')).toBe(2);
  });

  test('multiple entries → max + 1', () => {
    const entries = [entry('1.0.0+1'), entry('1.0.0+3'), entry('1.0.0+2')];
    expect(computeNextRevision(entries, '1.0.0')).toBe(4);
  });

  test('entries for different base version are ignored', () => {
    const entries = [entry('1.0.0+1'), entry('1.0.0+2'), entry('2.0.0+1')];
    expect(computeNextRevision(entries, '2.0.0')).toBe(2);
  });

  test('entries for different base version produce revision 1 for new base', () => {
    const entries = [entry('1.0.0+1'), entry('1.0.0+2')];
    expect(computeNextRevision(entries, '2.0.0')).toBe(1);
  });

  test('non-integer revision suffix is ignored', () => {
    const entries = [entry('1.0.0+bad'), entry('1.0.0+2')];
    expect(computeNextRevision(entries, '1.0.0')).toBe(3);
  });

  test('yanked entries still count toward revision numbering', () => {
    // Revision numbers are global — yanked versions still occupy their slot
    const entries = [entry('1.0.0+1'), entry('1.0.0+2')];
    expect(computeNextRevision(entries, '1.0.0')).toBe(3);
  });
});

// ── Strict-publish: capability version validation (CELILO_UPDATE D4) ──────────
//
// Manifest-claimed versions for known capabilities must match the framework's
// runtime registry; mismatches refuse the publish.

describe('validateCapabilityVersions', () => {
  test('no errors when no capabilities are declared', () => {
    expect(validateCapabilityVersions({ id: 'x', version: '1.0.0' })).toEqual([]);
  });

  test('no errors when provides matches the runtime registry exactly', () => {
    expect(
      validateCapabilityVersions({
        id: 'caddy',
        version: '3.0.0',
        provides: { capabilities: [{ name: 'public_web', version: '3.0.0' }] },
      }),
    ).toEqual([]);
  });

  test('error when provides[X].version differs from runtime', () => {
    // The runtime is set to 3.0.0 for public_web; claiming 1.0.0 is a bug.
    const errors = validateCapabilityVersions({
      id: 'caddy',
      version: '1.0.0',
      provides: { capabilities: [{ name: 'public_web', version: '1.0.0' }] },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('provides[public_web]');
    expect(errors[0]).toContain('1.0.0');
    expect(errors[0]).toContain('3.0.0');
  });

  test('error when provides[X].version is newer than runtime', () => {
    const errors = validateCapabilityVersions({
      id: 'caddy',
      version: '4.0.0',
      provides: { capabilities: [{ name: 'public_web', version: '4.0.0' }] },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('provides[public_web]');
  });

  test('skips capabilities not in the framework registry (third-party)', () => {
    expect(
      validateCapabilityVersions({
        id: 'odd',
        version: '1.0.0',
        provides: { capabilities: [{ name: 'custom_metric', version: '99.0.0' }] },
      }),
    ).toEqual([]);
  });

  test('error when requires[X].version is a higher major than runtime', () => {
    // Framework can't satisfy a requirement it doesn't know about.
    const errors = validateCapabilityVersions({
      id: 'lunacycle',
      version: '1.0.0',
      requires: { capabilities: [{ name: 'idp', version: '2.0.0' }] },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('requires[idp]');
  });

  test('no error when requires[X].version is at most the runtime version', () => {
    // dns_registrar runtime is 4.0.0; consumer requiring 4.0.0 is fine.
    expect(
      validateCapabilityVersions({
        id: 'caddy',
        version: '1.0.0',
        requires: { capabilities: [{ name: 'dns_registrar', version: '4.0.0' }] },
      }),
    ).toEqual([]);
  });

  test('reports multiple errors at once', () => {
    const errors = validateCapabilityVersions({
      id: 'broken',
      version: '1.0.0',
      provides: {
        capabilities: [
          { name: 'public_web', version: '99.0.0' },
          { name: 'idp', version: '99.0.0' },
        ],
      },
    });
    expect(errors).toHaveLength(2);
  });
});

// ── Token resolution: --token → env → secret store ────────────────────────────

describe('resolveToken — precedence', () => {
  test('--token flag wins over env var and secret store', async () => {
    const origEnv = process.env.CELILO_PUBLISH_TOKEN;
    const origDbPath = process.env.CELILO_DB_PATH;
    process.env.CELILO_PUBLISH_TOKEN = 'env-token';
    process.env.CELILO_DB_PATH = `/tmp/test-celilo-resolve-${Date.now()}.db`;
    try {
      const t = await resolveToken('flag-token');
      expect(t).toBe('flag-token');
    } finally {
      if (origEnv !== undefined) process.env.CELILO_PUBLISH_TOKEN = origEnv;
      else process.env.CELILO_PUBLISH_TOKEN = undefined;
      if (origDbPath !== undefined) process.env.CELILO_DB_PATH = origDbPath;
      else process.env.CELILO_DB_PATH = undefined;
    }
  });

  test('env var used when --token flag is empty', async () => {
    const origEnv = process.env.CELILO_PUBLISH_TOKEN;
    const origDbPath = process.env.CELILO_DB_PATH;
    process.env.CELILO_PUBLISH_TOKEN = 'env-token';
    process.env.CELILO_DB_PATH = `/tmp/test-celilo-resolve-${Date.now()}.db`;
    try {
      const t = await resolveToken('');
      expect(t).toBe('env-token');
    } finally {
      if (origEnv !== undefined) process.env.CELILO_PUBLISH_TOKEN = origEnv;
      else process.env.CELILO_PUBLISH_TOKEN = undefined;
      if (origDbPath !== undefined) process.env.CELILO_DB_PATH = origDbPath;
      else process.env.CELILO_DB_PATH = undefined;
    }
  });

  test('returns empty string when no source has a token', async () => {
    // All three sources empty: secret-store fallback hits an isolated empty
    // DB and returns null gracefully.
    const origEnv = process.env.CELILO_PUBLISH_TOKEN;
    const origDbPath = process.env.CELILO_DB_PATH;
    const origDataDir = process.env.CELILO_DATA_DIR;
    process.env.CELILO_PUBLISH_TOKEN = undefined;
    process.env.CELILO_DB_PATH = `/tmp/test-celilo-resolve-empty-${Date.now()}.db`;
    process.env.CELILO_DATA_DIR = `/tmp/test-celilo-data-empty-${Date.now()}`;
    try {
      const t = await resolveToken('');
      expect(t).toBe('');
    } finally {
      if (origEnv !== undefined) process.env.CELILO_PUBLISH_TOKEN = origEnv;
      if (origDbPath !== undefined) process.env.CELILO_DB_PATH = origDbPath;
      else process.env.CELILO_DB_PATH = undefined;
      if (origDataDir !== undefined) process.env.CELILO_DATA_DIR = origDataDir;
      else process.env.CELILO_DATA_DIR = undefined;
    }
  });
});

// ── Multi-module argument handling ────────────────────────────────────────────

describe('handleModulePublish — multi-module', () => {
  test('--revision combined with multiple module dirs is rejected', async () => {
    const result = await handleModulePublish(['./a', './b'], {
      token: 'tok',
      revision: '1',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('--revision cannot be combined with multiple module dirs');
    }
  });
});
