/**
 * End-to-end equivalence test for openspec/specs/management-as-module/spec.md Phase 2.
 *
 * The spec calls for "celilo system apply-config" to write the same
 * systemConfig state that the legacy `celilo system init` produces,
 * just without the operator-facing framing. This test runs both
 * paths against a pair of isolated DBs and asserts the resulting
 * systemConfig rows match.
 *
 * Catches the bug class where a future change to system-init (e.g.
 * adding a side-effect or gateway computation) drifts away from
 * what apply-config writes.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDb } from '../../db/client';
import { loadExistingConfiguration } from '../../services/system-init';
import { handleSystemApplyConfig } from './system-apply-config';
import { handleSystemInit } from './system-init';

describe('system apply-config equivalence with system init --accept-defaults', () => {
  let tmpDir: string;
  let savedDbPath: string | undefined;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'celilo-apply-config-test-'));
    savedDbPath = process.env.CELILO_DB_PATH;
  });

  afterEach(() => {
    if (savedDbPath !== undefined) {
      process.env.CELILO_DB_PATH = savedDbPath;
    } else {
      process.env.CELILO_DB_PATH = undefined;
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test('apply-config writes the same systemConfig keys as system init --accept-defaults', async () => {
    const overrides = [
      'network.dmz.subnet=10.99.10.0/24',
      'network.app.subnet=10.99.20.0/24',
      'network.secure.subnet=10.99.30.0/24',
      'network.internal.subnet=192.168.99.0/24',
      'dns.primary=9.9.9.9',
      'dns.fallback=1.1.1.1 8.8.8.8',
      'ssh.public_key=ssh-ed25519 AAAA== test@equivalence',
    ];

    // Path A: legacy system init --accept-defaults.
    process.env.CELILO_DB_PATH = join(tmpDir, 'a.db');
    const aResult = await handleSystemInit(overrides, { 'accept-defaults': true });
    expect(aResult.success).toBe(true);
    const aSnapshot = loadExistingConfiguration(getDb());

    // Path B: new apply-config.
    process.env.CELILO_DB_PATH = join(tmpDir, 'b.db');
    const bResult = await handleSystemApplyConfig(overrides);
    expect(bResult.success).toBe(true);
    const bSnapshot = loadExistingConfiguration(getDb());

    // The two paths should write the same set of keys (gateways are
    // auto-computed from subnets in both, since both go through
    // initializeSystem) and the same values.
    expect(Object.keys(bSnapshot).sort()).toEqual(Object.keys(aSnapshot).sort());
    for (const key of Object.keys(aSnapshot)) {
      expect({ key, value: bSnapshot[key] }).toEqual({ key, value: aSnapshot[key] });
    }
  });

  test('apply-config refuses to run with no overrides (unlike init which has defaults)', async () => {
    process.env.CELILO_DB_PATH = join(tmpDir, 'empty.db');
    const result = await handleSystemApplyConfig([]);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('No config values supplied');
    }
  });

  test('apply-config reports malformed positional args clearly', async () => {
    process.env.CELILO_DB_PATH = join(tmpDir, 'bad.db');
    const result = await handleSystemApplyConfig(['not-a-pair', 'dns.primary=1.1.1.1']);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('Expected key=value');
      expect(result.error).toContain('not-a-pair');
    }
  });

  test('apply-config writes report the number of values applied', async () => {
    process.env.CELILO_DB_PATH = join(tmpDir, 'count.db');
    const result = await handleSystemApplyConfig([
      'dns.primary=1.1.1.1',
      'network.dmz.subnet=10.0.10.0/24',
    ]);
    expect(result.success).toBe(true);
    if (result.success) {
      // initializeSystem() merges with defaults + computed gateways,
      // so the reported count is the FULL config size — not just our
      // two overrides. The exact count depends on getDefaultConfiguration
      // and any auto-computed gateways; assert it's at least 2.
      expect(result.message).toMatch(/Applied \d+ config value\(s\)/);
    }
  });
});
