import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/**
 * A module hook that writes its own config through `celilo module config set`
 * must be writing a key its manifest declares. celilo rejects an undeclared key
 * — correctly — but the rejection lands inside the hook, at deploy time, on a
 * box, where nothing the test suite runs will see it.
 *
 * That is not hypothetical. `iptables` wrote `interface_baseline` for the whole
 * of the firewall-interface-classification implementation without ever
 * declaring it. Every write failed with "Invalid config key", the hook logged a
 * warning and carried on, and every unit test and every e2e run stayed green
 * over a feature that never once armed. This gate is the thing that would have
 * said so on the first run.
 */

const REPO_ROOT = join(import.meta.dir, '../../../..');

/** Every `celilo module config set <module> <key>` a module's scripts perform. */
const CONFIG_WRITES: ReadonlyArray<{ module: string; sourceFile: string }> = [
  { module: 'iptables', sourceFile: 'scripts/firewall-functions.ts' },
  // `registered_peers` — the peers celilo imports off a running tunnel on the
  // adoption deploy (celilo#765). Same failure mode if it goes undeclared: the
  // write is rejected on the box, adoption never ends, and the tunnel's own
  // config stays the source of truth for who may reach the fleet.
  { module: 'wireguard', sourceFile: 'scripts/on_install.ts' },
  // `routes` — the private_web route table, held in the provider's own config
  // rather than celilo's `web_routes` (celilo#846). Undeclared, every consumer's
  // registration would be rejected on the box while the capability call
  // reported success, and the next deploy would render the routes away.
  { module: 'caddy-internal', sourceFile: 'scripts/private-web-functions.ts' },
];

function keysWrittenBy(module: string, sourceFile: string): string[] {
  const source = readFileSync(join(REPO_ROOT, 'modules', module, sourceFile), 'utf-8');
  // The argv form: 'module', 'config', 'set', '<module>', '<key>', ...
  const argv = /'module',\s*'config',\s*'set',\s*'([\w-]+)',\s*'([\w-]+)'/g;
  const keys: string[] = [];
  for (const m of source.matchAll(argv)) {
    expect(m[1]).toBe(module);
    keys.push(m[2] as string);
  }
  return keys;
}

function declaredKeys(module: string): Set<string> {
  const manifestPath = join(REPO_ROOT, 'modules', module, 'manifest.yml');
  const manifest = parse(readFileSync(manifestPath, 'utf-8')) as {
    variables?: { declares?: Array<{ name?: string }>; owns?: Array<{ name?: string }> };
  };
  const declares = manifest.variables?.declares ?? [];
  const owns = manifest.variables?.owns ?? [];
  return new Set([...declares, ...owns].flatMap((v) => (v.name ? [v.name] : [])));
}

/**
 * The module's JSON schema, or null when it ships none.
 *
 * `schema/user_config.json` is optional — `celilo module config set` validates
 * against the MANIFEST (`module-config.ts`), so a module without a schema is
 * fully checked by the assertion above this one. Returning null rather than
 * throwing keeps such a module in the gate instead of out of it.
 */
function schemaProperties(module: string): Set<string> | null {
  const schemaPath = join(REPO_ROOT, 'modules', module, 'schema/user_config.json');
  if (!existsSync(schemaPath)) return null;
  const schema = JSON.parse(readFileSync(schemaPath, 'utf-8')) as {
    properties?: Record<string, unknown>;
  };
  return new Set(Object.keys(schema.properties ?? {}));
}

describe('a module only writes config keys it declares', () => {
  for (const { module, sourceFile } of CONFIG_WRITES) {
    test(`${module} writes only declared keys`, () => {
      const written = keysWrittenBy(module, sourceFile);
      expect(written.length).toBeGreaterThan(0);

      const declared = declaredKeys(module);
      const inSchema = schemaProperties(module);
      for (const key of written) {
        expect({ key, declaredInManifest: declared.has(key) }).toEqual({
          key,
          declaredInManifest: true,
        });
        if (inSchema) {
          expect({ key, presentInSchema: inSchema.has(key) }).toEqual({
            key,
            presentInSchema: true,
          });
        }
      }
    });
  }
});
