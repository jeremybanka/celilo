/**
 * Every `$system:` derivation a shipped module declares must actually resolve.
 *
 * This gate exists because two of them never did, for months, in silence.
 * `technitium`'s `vpn_subnet` and `secure_mgmt_subnet` derive from
 * `$system:network.control-plane-vpn.subnet` and
 * `$system:network.secure-mgmt.subnet`. The derivation matched config keys as
 * `[a-zA-Z0-9_.]+` — no hyphen — so it looked up `network.control`, threw
 * "Missing system config", and the throw was discarded because both variables
 * are `required: false`. The values stayed undefined, the resolver built no
 * split-horizon view for either network, and nothing anywhere went red.
 *
 * Three things had to line up for that to stay hidden, and this gate breaks the
 * chain at the only point that generalises:
 *
 *   - the unit tests for the view builder are thorough, and every one of them
 *     HANDS IT the zone list, so they proved the rendering of views the fleet
 *     could not produce;
 *   - no e2e reaches either zone (celilo#786), so the suite could not disagree;
 *   - the failure mode of a broken optional derive is silence, by design.
 *
 * So the assertion is deliberately blunt: put a sentinel in system config under
 * the key the manifest names, run the REAL resolver, and require the sentinel
 * back. Nothing here knows about hyphens — a test that did would only catch the
 * one character we already know about.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { VariableDeclare } from '../../src/manifest/schema';
import { resolveDeclarativeDerivation } from '../../src/variables/declarative-derivation';
import type { ResolutionContext } from '../../src/variables/types';

const MODULES_DIR = join(import.meta.dir, '..', '..', '..', '..', 'modules');
const SENTINEL = 'RESOLVED-SENTINEL';

interface SystemDerive {
  module: string;
  variable: string;
  template: string;
  /** The whole key the author wrote, read permissively — not by the resolver's rules. */
  key: string;
}

/**
 * Pull `$system:<key>` / `${system:<key>}` references out of a template as the
 * AUTHOR meant them: everything up to a delimiter that cannot be part of a key.
 *
 * Deliberately more permissive than the resolver. If the resolver's own regex
 * were reused here the test would agree with the bug — that is exactly how a
 * truncated key goes unnoticed.
 */
function systemKeysIn(template: string): string[] {
  return [...template.matchAll(/\$\{?system:([^}\s"'/,)]+)\}?/g)].map((m) => m[1]);
}

function collectSystemDerives(): SystemDerive[] {
  const derives: SystemDerive[] = [];
  for (const entry of readdirSync(MODULES_DIR)) {
    if (entry === 'archive' || entry.startsWith('.')) continue;
    const manifestPath = join(MODULES_DIR, entry, 'manifest.yml');
    try {
      if (!statSync(manifestPath).isFile()) continue;
    } catch {
      continue;
    }
    const manifest = parse(readFileSync(manifestPath, 'utf-8')) as {
      variables?: { owns?: VariableDeclare[] };
    };
    for (const variable of manifest.variables?.owns ?? []) {
      const template = variable.derive_from;
      if (typeof template !== 'string') continue;
      for (const key of systemKeysIn(template)) {
        derives.push({ module: entry, variable: variable.name, template, key });
      }
    }
  }
  return derives;
}

const systemDerives = collectSystemDerives();

function contextWith(key: string): ResolutionContext {
  return {
    moduleId: 'gate',
    selfConfig: {},
    systemConfig: { [key]: SENTINEL },
    systemSecrets: {},
    secrets: {},
    capabilities: {},
  };
}

describe('every module $system: derivation resolves', () => {
  test('the modules in this repo declare some, so the gate is not vacuous', () => {
    expect(systemDerives.length).toBeGreaterThan(0);
  });

  test.each(systemDerives.map((d) => [`${d.module}.${d.variable} → ${d.template}`, d] as const))(
    '%s',
    (_label, derive) => {
      const variable: VariableDeclare = {
        name: derive.variable,
        type: 'string',
        required: true,
        source: 'system',
        derive_from: derive.template,
      };

      // `required: true` on purpose, whatever the manifest says: an optional
      // variable swallows the throw, which is the property that hid this for
      // months. Here we want the failure.
      expect(() => resolveDeclarativeDerivation(variable, contextWith(derive.key))).not.toThrow();
      expect(resolveDeclarativeDerivation(variable, contextWith(derive.key))).toContain(SENTINEL);
    },
  );

  /**
   * The specific pair that was dead. Named explicitly rather than left to the
   * generated cases above, so the next reader sees which two this is about
   * without cross-referencing the manifest.
   */
  test('technitium reads the control-plane and VPN networks, whose names carry hyphens', () => {
    const keys = systemDerives.filter((d) => d.module === 'technitium').map((d) => d.key);
    expect(keys).toContain('network.secure-mgmt.subnet');
    expect(keys).toContain('network.control-plane-vpn.subnet');
  });
});
