/**
 * Tests for capability function loader
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HookLogger, RouteReadView } from '@celilo/capabilities';
import type { DbClient } from '../db/client';
import { upsertModuleConfig } from '../services/module-config';
import { cleanupTestDatabase, setupTestDatabase } from '../test-utils/database';
import { loadCapabilityFunctions } from './capability-loader';

const noopLogger: HookLogger = {
  info() {},
  warn() {},
  error() {},
  success() {},
};

// Minimal test module that exports a default factory
const TEST_REGISTER_HOST_MODULE = `
export default function registerHost(context) {
  return {
    host: context.config.primary_domain,
    hasSecrets: !!context.secrets.ddns_password,
  };
}
`;

describe('Capability Loader', () => {
  let db: DbClient;
  let tempDir: string;

  beforeEach(async () => {
    db = await setupTestDatabase();
    tempDir = join(
      tmpdir(),
      `celilo-cap-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(async () => {
    await cleanupTestDatabase(db);
  });

  test('returns empty object when no capabilities are registered', async () => {
    const result = await loadCapabilityFunctions('test-module', db, noopLogger);
    expect(result).toEqual({});
  });

  test('returns empty object when capability is registered but module does not exist', async () => {
    const modulePath = join(tempDir, 'namecheap');
    mkdirSync(modulePath, { recursive: true });

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('namecheap', 'Namecheap', '2.0.0', '${modulePath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at) VALUES ('namecheap', 'dns_registrar', '2.0.0', '{}', unixepoch())`,
    );

    const result = await loadCapabilityFunctions('caddy', db, noopLogger);
    expect(result).toEqual({});
  });

  test('loads dns_registrar capability when module, config, and secrets exist', async () => {
    // Create module directory with register-host module
    const modulePath = join(tempDir, 'namecheap');
    const scriptsDir = join(modulePath, 'scripts');
    mkdirSync(scriptsDir, { recursive: true });
    writeFileSync(join(scriptsDir, 'register-host.ts'), TEST_REGISTER_HOST_MODULE);

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('namecheap', 'Namecheap', '2.0.0', '${modulePath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at) VALUES ('namecheap', 'dns_registrar', '2.0.0', '{}', unixepoch())`,
    );
    upsertModuleConfig(db, 'namecheap', 'primary_domain', 'example.com');

    // Set encrypted secrets
    const { encryptSecret } = await import('../secrets/encryption');
    const { getOrCreateMasterKey } = await import('../secrets/master-key');
    const masterKey = await getOrCreateMasterKey();

    const ddnsPasswordEnc = encryptSecret('test-ddns-password', masterKey);
    db.$client.run(
      `INSERT INTO secrets (module_id, name, encrypted_value, iv, auth_tag) VALUES ('namecheap', 'ddns_password', '${ddnsPasswordEnc.encryptedValue}', '${ddnsPasswordEnc.iv}', '${ddnsPasswordEnc.authTag}')`,
    );

    const result = await loadCapabilityFunctions('caddy', db, noopLogger);

    expect(result).toHaveProperty('dns_registrar');
    expect(result.dns_registrar).toBeTruthy();
  });

  test('injects a read-only web_routes view into the public_web provider own hooks (ISS-0035)', async () => {
    const modulePath = join(tempDir, 'caddy');
    mkdirSync(modulePath, { recursive: true });
    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('caddy', 'Caddy', '1.0.0', '${modulePath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at) VALUES ('caddy', 'public_web', '1.0.0', '{}', unixepoch())`,
    );
    db.$client.run(
      `INSERT INTO web_routes (slug, module_id, type, path, hostname, target_host, target_port, websocket) VALUES ('apt--root', 'apt-repo', 'reverse_proxy', '/', 'apt.example.com', '10.0.20.50', 8080, 0)`,
    );
    db.$client.run(
      `INSERT INTO web_routes (slug, module_id, type, path, hostname, target_host, target_port, websocket) VALUES ('auth--root', 'authentik', 'reverse_proxy', '/', 'auth.example.com', '10.0.20.51', 9000, 0)`,
    );

    // caddy running its OWN hook gets a read-only view of the route registry.
    const provider = await loadCapabilityFunctions('caddy', db, noopLogger);
    expect(provider).toHaveProperty('web_routes');
    const view = provider.web_routes as RouteReadView;
    const all = view.getAllRoutes();
    expect(all).toHaveLength(2);
    expect(all.map((r) => r.hostname).sort()).toEqual(['apt.example.com', 'auth.example.com']);
    expect(view.getRoutes('apt-repo').map((r) => r.hostname)).toEqual(['apt.example.com']);

    // A consumer (not the provider) never sees the route table.
    const consumer = await loadCapabilityFunctions('apt-repo', db, noopLogger);
    expect(consumer).not.toHaveProperty('web_routes');
  });
});
