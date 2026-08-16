/**
 * §5.3 — the recurrence gate. No module writes a network definition.
 *
 * `system apply-config` refuses `network.*` keys at runtime, which is the real
 * enforcement. This is the second half, and it exists because a runtime refusal
 * only fires when someone runs the code: a module shipping a write that fails on
 * the operator's box at deploy time is a worse outcome than a red test here.
 *
 * It is deliberately CRUDE — a grep over shipped module sources for the shapes
 * that write system config. A precise check would need to know which of celilo's
 * config surfaces each module reaches and how; a crude one fails loudly on
 * anything resembling the old pattern and is trivial to satisfy honestly by not
 * writing networks. When it fires on something legitimate, the fix is to widen
 * the reasons list below WITH a reason, not to soften the pattern.
 *
 * What it cannot see: a key assembled at runtime (`network.${zone}.subnet` is
 * caught by the template pattern, but `'net' + 'work.'` is not). That is fine.
 * This gate is for the honest mistake — copying an existing module — not for
 * someone determined to get around it, whom the runtime refusal stops anyway.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MODULES_DIR = join(import.meta.dir, '..', '..', '..', '..', 'modules');

/**
 * Writing a network key: the literal form `network.<name>.subnet=`, and the
 * templated form a loop would build. Both are how it was actually done —
 * `wireguard` wrote the first, `iptables` built the second.
 */
const NETWORK_WRITE = /network\.(?:\$\{[^}]+\}|[a-z][a-z0-9-]*)\.(?:subnet|gateway|vlan)\s*=/;

/** Lines that mention the keys without writing them. */
const NOT_A_WRITE = [
  // Prose. Comments explaining the rule quote the very shape the rule forbids —
  // this file does it too — and a gate that cannot tell an explanation from an
  // instruction trains people to stop explaining.
  /^\s*(?:\*|\/\/|#)/,
  // `derive_from: "$system:network.dmz.subnet"` — the supported way to READ one.
  /\$system:network\./,
  // `celilo system config get network.…` — reading, not writing.
  /config['"\s,]+get/,
];

interface Offence {
  file: string;
  line: number;
  text: string;
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'generated' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      sourceFiles(full, acc);
    } else if (/\.(ts|yml|yaml)$/.test(entry) && !entry.endsWith('.test.ts')) {
      acc.push(full);
    }
  }
  return acc;
}

function findNetworkWrites(): Offence[] {
  const offences: Offence[] = [];
  for (const entry of readdirSync(MODULES_DIR)) {
    if (entry === 'archive' || entry.startsWith('.')) continue;
    const moduleDir = join(MODULES_DIR, entry);
    if (!statSync(moduleDir).isDirectory()) continue;

    for (const file of sourceFiles(moduleDir)) {
      const lines = readFileSync(file, 'utf-8').split('\n');
      lines.forEach((text, index) => {
        if (!NETWORK_WRITE.test(text)) return;
        if (NOT_A_WRITE.some((allowed) => allowed.test(text))) return;
        offences.push({
          file: file.slice(MODULES_DIR.length + 1),
          line: index + 1,
          text: text.trim(),
        });
      });
    }
  }
  return offences;
}

describe('no module writes a network definition (§5.3)', () => {
  test('the shipped modules define no networks', () => {
    const offences = findNetworkWrites();

    expect(
      offences,
      offences.length === 0
        ? ''
        : [
            "A module is writing a network definition. Networks are celilo's:",
            ...offences.map((o) => `  ${o.file}:${o.line}  ${o.text}`),
            '',
            'Declare the network instead — `requires.networks: [{name: <network>}]` — and read',
            'it with `source: system` / `derive_from: "$system:network.<name>.subnet"`.',
            'celilo supplies the value, asking the operator when it holds none.',
          ].join('\n'),
    ).toEqual([]);
  });

  /**
   * Prove the gate fails (Rule 7.6). A gate over a tree that already complies
   * passes whether or not it works, so the pattern is exercised directly against
   * the two shapes that were really there before this change.
   */
  test('it catches the two forms that actually shipped', () => {
    // wireguard's, verbatim.
    expect(NETWORK_WRITE.test('`network.control-plane-vpn.subnet=${config.client_subnet}`')).toBe(
      true,
    );
    // iptables', verbatim — the templated zone is the one a naive pattern misses.
    expect(NETWORK_WRITE.test('args.push(`network.${n.zone}.subnet=${n.subnet}`);')).toBe(true);
    expect(NETWORK_WRITE.test('args.push(`network.${n.zone}.gateway=${n.gateway}`);')).toBe(true);
  });

  test('it does not fire on the supported way to READ a network', () => {
    const read = 'derive_from: "$system:network.control-plane-vpn.subnet"';
    const fires = NETWORK_WRITE.test(read) && !NOT_A_WRITE.some((a) => a.test(read));
    expect(fires).toBe(false);
  });
});
