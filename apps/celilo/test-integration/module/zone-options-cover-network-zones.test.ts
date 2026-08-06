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
