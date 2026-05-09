/**
 * Regression tests for the deploy-side missing-secret discovery path.
 *
 * Background: there are two implementations of "find missing secrets" —
 * `validateModuleSecrets` (used by `module generate`) and
 * `findMissingRequiredVariables` (used by `module deploy`). When we
 * added `type: string-map` and the matching `key_label` / `value_label`
 * for the add-loop UX, the deploy path was silently dropping those
 * fields, so `celilo module deploy namecheap` kept hitting the old
 * single-prompt JSON UX even after the manifest declared `string-map`.
 *
 * These tests pin down that the manifest-declared metadata propagates
 * through the deploy validation, so the bus payload that downstream
 * code emits carries the type signal the responder needs.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DbClient, getDb } from '../db/client';
import { modules, secrets } from '../db/schema';
import type { ModuleManifest } from '../manifest/schema';
import { findMissingRequiredVariables } from './deploy-validation';

function manifestWithStringMapSecret(): ModuleManifest {
  return {
    celilo_contract: '1.0',
    id: 'testmod',
    name: 'Test Module',
    version: '1.0.0',
    description: 'fixture',
    secrets: {
      declares: [
        {
          name: 'ddns_passwords',
          type: 'string-map',
          required: true,
          description: 'DDNS password per managed domain',
          sensitive: true,
          key_label: 'Domain',
          value_label: 'Password',
        },
      ],
    },
  } as unknown as ModuleManifest;
}

function manifestWithPlainStringSecret(): ModuleManifest {
  return {
    celilo_contract: '1.0',
    id: 'testmod',
    name: 'Test Module',
    version: '1.0.0',
    description: 'fixture',
    secrets: {
      declares: [
        {
          name: 'api_key',
          type: 'string',
          required: true,
          description: 'Upstream API key',
          sensitive: true,
        },
      ],
    },
  } as unknown as ModuleManifest;
}

describe('findMissingRequiredVariables (deploy path)', () => {
  let tempDir: string;
  let db: DbClient;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'celilo-deploy-validation-'));
    process.env.CELILO_DB_PATH = join(tempDir, 'test.db');
    db = getDb();
    db.insert(modules)
      .values({
        id: 'testmod',
        name: 'Test Module',
        sourcePath: tempDir,
        version: '1.0.0',
        manifestData: {},
      })
      .run();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    process.env.CELILO_DB_PATH = undefined;
  });

  // The bug we're guarding against: the deploy used to drop type +
  // labels on the floor here, so the bus payload arrived with type:
  // 'string' and the responder defaulted to single-line input.
  test('propagates type / key_label / value_label for string-map secrets', async () => {
    const missing = await findMissingRequiredVariables(
      'testmod',
      manifestWithStringMapSecret(),
      db,
    );
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({
      name: 'ddns_passwords',
      source: 'secret',
      type: 'string-map',
      key_label: 'Domain',
      value_label: 'Password',
      description: 'DDNS password per managed domain',
    });
  });

  test('plain string secrets still arrive with type=string and no labels', async () => {
    const missing = await findMissingRequiredVariables(
      'testmod',
      manifestWithPlainStringSecret(),
      db,
    );
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({
      name: 'api_key',
      source: 'secret',
      type: 'string',
      description: 'Upstream API key',
    });
    expect(missing[0].key_label).toBeUndefined();
    expect(missing[0].value_label).toBeUndefined();
  });

  test('configured secrets are not reported as missing', async () => {
    db.insert(secrets)
      .values({
        moduleId: 'testmod',
        name: 'ddns_passwords',
        encryptedValue: 'dummy',
        iv: 'dummy',
        authTag: 'dummy',
      })
      .run();
    const missing = await findMissingRequiredVariables(
      'testmod',
      manifestWithStringMapSecret(),
      db,
    );
    expect(missing).toHaveLength(0);
  });

  test('optional secrets are skipped (only required show up)', async () => {
    const manifest = {
      ...manifestWithStringMapSecret(),
      secrets: {
        declares: [
          {
            name: 'ddns_passwords',
            type: 'string-map',
            required: false,
            description: 'optional',
            sensitive: true,
          },
        ],
      },
    } as unknown as ModuleManifest;
    const missing = await findMissingRequiredVariables('testmod', manifest, db);
    expect(missing).toHaveLength(0);
  });
});
