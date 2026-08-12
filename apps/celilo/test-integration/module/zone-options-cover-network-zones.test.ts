/**
 * A hand-maintained copy of NETWORK_ZONES, in a manifest, that had already
 * dropped two entries.
 *
 * `modules/iptables/manifest.yml` asks the operator which zones the firewall has
 * interfaces on, and offers a fixed `options` list. That list is a duplicate of
 * `NETWORK_ZONES` (apps/celilo/src/db/schema.ts) maintained by hand, and it was
 * missing `secure-mgmt` and `external` — so an operator could not declare,
 * through the supported surface, that the firewall holds a leg on celilo's own
 * control plane. On the production fleet it does.
 *
 * This is the SECOND instance of the same bug class. schema.ts already carries a
 * comment about a runtime copy of the list silently dropping `secure-mgmt`, with
 * zone validation then returning null and callers falling back to a
 * wrong-but-valid zone. That one was fixed by deriving the type from the array.
 * A YAML manifest cannot derive from a TypeScript constant, so the only thing
 * that can stop a third instance is a test that compares them.
 *
 * Deliberately checks EVERY module manifest, not just iptables: the next module
 * to offer a zone picker should not have to know this history.
 *
 * ── And a THIRD copy, which this gate originally missed ──
 *
 * Fixing the manifest was not enough. `modules/<id>/schema/user_config.json`
 * carries its own `enum` for the same field, and iptables' still read
 * `["dmz","app","secure","internal"]` — missing `secure-mgmt` AND `external`.
 * The manifest offered a zone the schema then rejected, so declaring the
 * firewall's public leg failed validation at `module config set` with
 * "/4 must be equal to one of the allowed values", naming an array index and
 * nothing else.
 *
 * That is the same bug class the comment in `modules/iptables/manifest.yml`
 * describes, in the file next door, surviving a gate written specifically to
 * stop it. A recurrence gate is only as good as the copies it knows about, so
 * this one now checks both surfaces.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { NETWORK_ZONES } from '../../src/db/schema';

const MODULES_DIR = join(import.meta.dir, '..', '..', '..', '..', 'modules');

interface ManifestVariable {
  name?: string;
  options?: Array<{ value?: unknown }>;
}

/** Every module manifest that declares a variable named `zones` with an option list. */
function manifestsWithZoneOptions(): Array<{ moduleId: string; values: string[] }> {
  const found: Array<{ moduleId: string; values: string[] }> = [];
  for (const entry of readdirSync(MODULES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(MODULES_DIR, entry.name, 'manifest.yml');
    let raw: string;
    try {
      raw = readFileSync(manifestPath, 'utf-8');
    } catch {
      continue; // not a module dir
    }
    // `owns` is the declaration list; `declares` is checked too so a manifest
    // using the other spelling cannot slip past this gate unnoticed.
    const manifest = parse(raw) as {
      variables?: { owns?: ManifestVariable[]; declares?: ManifestVariable[] };
    };
    const declared = [...(manifest.variables?.owns ?? []), ...(manifest.variables?.declares ?? [])];
    const zones = declared.find((v) => v.name === 'zones');
    if (!zones?.options) continue;
    found.push({
      moduleId: entry.name,
      values: zones.options.map((o) => String(o.value)),
    });
  }
  return found;
}

interface ZoneSchema {
  properties?: { zones?: { items?: { enum?: unknown[] } } };
}

/** Every module JSON schema that constrains a `zones` array with an enum. */
function schemasWithZoneEnums(): Array<{ moduleId: string; values: string[] }> {
  const found: Array<{ moduleId: string; values: string[] }> = [];
  for (const entry of readdirSync(MODULES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const schemaPath = join(MODULES_DIR, entry.name, 'schema', 'user_config.json');
    let raw: string;
    try {
      raw = readFileSync(schemaPath, 'utf-8');
    } catch {
      continue; // no user_config schema
    }
    const schema = JSON.parse(raw) as ZoneSchema;
    const values = schema.properties?.zones?.items?.enum;
    if (!values) continue;
    found.push({ moduleId: entry.name, values: values.map(String) });
  }
  return found;
}

describe('a module JSON schema accepts every zone its manifest offers', () => {
  test('at least one schema constrains zones (the test has something to check)', () => {
    expect(schemasWithZoneEnums().length).toBeGreaterThan(0);
  });

  test.each(schemasWithZoneEnums().map((s) => s.moduleId))(
    '%s schema enum is exactly NETWORK_ZONES',
    (moduleId) => {
      const found = schemasWithZoneEnums().find((s) => s.moduleId === moduleId);
      if (!found) throw new Error(`no zones enum found for ${moduleId}`);
      const offered = new Set(found.values);
      const canonical = new Set<string>(NETWORK_ZONES);
      // Missing is the original defect: a zone the manifest offers and the
      // schema then rejects, failing at `module config set` rather than at the
      // interview, with an error naming an array index.
      const missing = [...canonical].filter((z) => !offered.has(z));
      const extra = [...offered].filter((z) => !canonical.has(z));
      expect({ missing, extra }).toEqual({ missing: [], extra: [] });
    },
  );

  test('the manifest and the schema agree, module by module', () => {
    // The two surfaces are written by hand in different files; the whole failure
    // was that they disagreed and only one had a gate.
    for (const schema of schemasWithZoneEnums()) {
      const manifest = manifestsWithZoneOptions().find((m) => m.moduleId === schema.moduleId);
      if (!manifest) continue;
      expect({ module: schema.moduleId, values: new Set(schema.values) }).toEqual({
        module: schema.moduleId,
        values: new Set(manifest.values),
      });
    }
  });
});

describe('a manifest zone picker offers every zone celilo has', () => {
  test('at least one manifest declares a zone picker (the test has something to check)', () => {
    // Without this, deleting the `options` block anywhere would make the suite
    // below vacuously green — the failure mode this whole file exists to stop.
    expect(manifestsWithZoneOptions().length).toBeGreaterThan(0);
  });

  test('iptables offers all of them, secure-mgmt and external included', () => {
    const iptables = manifestsWithZoneOptions().find((m) => m.moduleId === 'iptables');
    if (!iptables) throw new Error('modules/iptables/manifest.yml declares no zones options');
    expect(new Set(iptables.values)).toEqual(new Set(NETWORK_ZONES));
  });

  test.each(manifestsWithZoneOptions().map((m) => m.moduleId))(
    '%s offers exactly NETWORK_ZONES — no drift in either direction',
    (moduleId) => {
      const found = manifestsWithZoneOptions().find((m) => m.moduleId === moduleId);
      if (!found) throw new Error(`no zone options found for ${moduleId}`);
      const offered = new Set(found.values);
      const canonical = new Set<string>(NETWORK_ZONES);

      // Missing: the original defect — a zone celilo supports that the operator
      // cannot pick.
      const missing = [...canonical].filter((z) => !offered.has(z));
      // Extra: a zone the manifest offers that celilo does not recognise, which
      // would be accepted at the interview and rejected later.
      const extra = [...offered].filter((z) => !canonical.has(z));

      expect({ missing, extra }).toEqual({ missing: [], extra: [] });
    },
  );
});
