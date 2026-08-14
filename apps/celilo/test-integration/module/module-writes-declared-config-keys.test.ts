import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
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

function schemaProperties(module: string): Set<string> {
  const schemaPath = join(REPO_ROOT, 'modules', module, 'schema/user_config.json');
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
        expect({ key, presentInSchema: inSchema.has(key) }).toEqual({
          key,
          presentInSchema: true,
        });
      }
    });
  }
});
