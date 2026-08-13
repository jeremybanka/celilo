/**
 * §6 and §7 — the interface conditions a converge refuses on.
 *
 * Both are blocking for the same reason: celilo cannot say what the interface is
 * FOR, so anything it renders is a guess. Refusing leaves the working ruleset in
 * place, which is strictly safer than acting on a guess — and unlike disabling,
 * it cannot sever an uplink as a side effect.
 */

import { describe, expect, test } from 'bun:test';
import {
  blockingInterfaceFindings,
  checkInterfaces,
  formatInterfaceRefusal,
  parseInterfaceTable,
} from './interface-checks';

const DECLARED = [
  { zone: 'internal', subnet: '192.168.0.0/24' },
  { zone: 'dmz', subnet: '10.0.10.0/24' },
];

function table(...lines: Array<[string, string]>): string {
  return lines.map(([n, ip], i) => `${i + 1}: ${n}  inet ${ip}/24 scope global ${n}`).join('\n');
}

function codes(findings: { code: string }[]): string[] {
  return findings.map((f) => f.code);
}

describe('parseInterfaceTable', () => {
  test('reads every global address, not just the first non-private one', () => {
    // The whole point of a separate parser: `parseExternalInterface` selects the
    // EDGE, which is a different question from describing the box.
    expect(parseInterfaceTable(table(['eth0', '192.168.0.254'], ['eth1', '10.0.10.1']))).toEqual([
      { name: 'eth0', ip: '192.168.0.254' },
      { name: 'eth1', ip: '10.0.10.1' },
    ]);
  });

  test('skips inet6 and malformed lines', () => {
    const out = ['1: lo inet6 ::1/128 scope host', '2: eth0 inet 10.0.10.1/24 scope global'].join(
      '\n',
    );
    expect(parseInterfaceTable(out)).toEqual([{ name: 'eth0', ip: '10.0.10.1' }]);
  });
});

describe('§6 — a carrier-grade NAT interface is refused, not routed around', () => {
  test('a 100.64/10 leg blocks, naming the interface and address', () => {
    const findings = checkInterfaces({
      interfaceTable: table(['eth0', '192.168.0.254'], ['eth1', '100.83.4.17']),
      declaredZones: DECLARED,
    });
    expect(codes(findings)).toContain('carrier-grade-nat');
    const f = findings.find((x) => x.code === 'carrier-grade-nat');
    expect(f?.severity).toBe('error');
    expect(f?.interfaces).toEqual(['eth1 (100.83.4.17)']);
  });

  test('the message says WHY, not just that it is disallowed', () => {
    // "no external interface found" does not convey "your uplink holds an
    // address that belongs to your carrier".
    const f = checkInterfaces({
      interfaceTable: table(['eth1', '100.83.4.17']),
      declaredZones: DECLARED,
    })[0];
    expect(f.message).toContain('belongs to the carrier');
    expect(f.message).toContain('RFC 6598');
  });

  test('the RFC 6598 boundaries', () => {
    const carrier = (ip: string) =>
      codes(checkInterfaces({ interfaceTable: table(['eth0', ip]), declaredZones: DECLARED }));
    expect(carrier('100.64.0.0')).toContain('carrier-grade-nat');
    expect(carrier('100.127.255.255')).toContain('carrier-grade-nat');
    // Just outside — ordinary public space, and a legitimate edge.
    expect(carrier('100.63.255.255')).not.toContain('carrier-grade-nat');
    expect(carrier('100.128.0.0')).not.toContain('carrier-grade-nat');
  });

  test('a carrier leg blocks even when a real public leg is also present', () => {
    // celilo could "work" here by using the public leg. It refuses anyway: an
    // interface it cannot describe is a fact about the box, not about whether
    // this particular converge could muddle through.
    const findings = checkInterfaces({
      interfaceTable: table(['eth1', '100.83.4.17'], ['eth2', '203.0.113.100']),
      declaredZones: DECLARED,
    });
    expect(codes(findings)).toContain('carrier-grade-nat');
  });

  test('every carrier leg is named, not just the first', () => {
    const f = checkInterfaces({
      interfaceTable: table(['eth1', '100.83.4.17'], ['eth2', '100.90.1.1']),
      declaredZones: DECLARED,
    })[0];
    expect(f.interfaces).toEqual(['eth1 (100.83.4.17)', 'eth2 (100.90.1.1)']);
  });
});

describe('§7 — an ambiguous external edge is refused, never guessed', () => {
  const twoPublic = table(['eth1', '203.0.113.100'], ['eth2', '198.51.100.7']);

  test('two public legs and no designation blocks, naming BOTH', () => {
    const findings = checkInterfaces({ interfaceTable: twoPublic, declaredZones: DECLARED });
    const f = findings.find((x) => x.code === 'ambiguous-external-edge');
    expect(f?.severity).toBe('error');
    expect(f?.interfaces).toEqual(['eth1 (203.0.113.100)', 'eth2 (198.51.100.7)']);
  });

  test('§7.2 — designation resolves it, and reads the existing zone.external.ip', () => {
    const findings = checkInterfaces({
      interfaceTable: twoPublic,
      declaredZones: DECLARED,
      designatedExternalIp: '198.51.100.7',
    });
    expect(codes(findings)).not.toContain('ambiguous-external-edge');
  });

  test('exactly one public leg needs no designation', () => {
    const findings = checkInterfaces({
      interfaceTable: table(['eth0', '192.168.0.254'], ['eth1', '203.0.113.100']),
      declaredZones: DECLARED,
    });
    expect(findings).toEqual([]);
  });

  test('a designation matching NEITHER candidate does not rescue it', () => {
    // Falling back to the first would be the old behaviour wearing a config key.
    const findings = checkInterfaces({
      interfaceTable: twoPublic,
      declaredZones: DECLARED,
      designatedExternalIp: '192.0.2.1',
    });
    expect(codes(findings)).toContain('ambiguous-external-edge');
  });

  /**
   * §7.4 — PROVE IT. The same input silently returned the first interface
   * before this change.
   *
   * `parseExternalInterface` walks the table and returns the first publicly
   * routable address it meets. Given two, it picked one by ENUMERATION ORDER —
   * no warning, no override, and the choice would flip if the kernel renumbered
   * the interfaces. That is the behaviour this finding replaces, reproduced here
   * so the difference is visible rather than asserted.
   */
  test('§7.4: the old selector picks eth1 silently; the check refuses', async () => {
    const { parseExternalInterface } = await import('./iptables-rules');

    const silentlyChosen = parseExternalInterface(twoPublic);
    expect(silentlyChosen).toEqual({ name: 'eth1', ip: '203.0.113.100' });

    const findings = checkInterfaces({ interfaceTable: twoPublic, declaredZones: DECLARED });
    expect(codes(findings)).toContain('ambiguous-external-edge');

    // And the refusal names the one the old code would have discarded in
    // silence, which is the whole difference.
    expect(findings[0].interfaces).toContain('eth2 (198.51.100.7)');
  });

  test('a declared zone containing public space is NOT an edge candidate', () => {
    // `zone` beats `external`: if an operator declared it, that declaration is
    // the answer, and there is nothing ambiguous about it.
    const findings = checkInterfaces({
      interfaceTable: twoPublic,
      declaredZones: [...DECLARED, { zone: 'app', subnet: '198.51.100.0/24' }],
    });
    expect(findings).toEqual([]);
  });
});

describe('a firewall celilo fully understands produces no findings', () => {
  test('declared legs plus one public edge is clean', () => {
    // The positive control. A check that fires on a healthy firewall teaches an
    // operator to ignore it.
    expect(
      checkInterfaces({
        interfaceTable: table(
          ['lo', '127.0.0.1'],
          ['eth0', '192.168.0.254'],
          ['eth1', '10.0.10.1'],
          ['eth2', '203.0.113.100'],
        ),
        declaredZones: DECLARED,
      }),
    ).toEqual([]);
  });

  test('a downstream firewall with only RFC1918 legs is clean — the production shape', () => {
    // No external edge at all is normal: exposure delegates upstream.
    expect(
      checkInterfaces({
        interfaceTable: table(['eth0', '192.168.0.254'], ['eth1', '10.0.10.1']),
        declaredZones: DECLARED,
      }),
    ).toEqual([]);
  });
});

describe('the refusal message', () => {
  test('names the firewall, every code, and the interfaces', () => {
    const findings = checkInterfaces({
      interfaceTable: table(['eth1', '100.83.4.17'], ['eth2', '203.0.113.100']),
      declaredZones: DECLARED,
    });
    const text = formatInterfaceRefusal('192.168.0.254', blockingInterfaceFindings(findings));
    expect(text).toContain('192.168.0.254');
    expect(text).toContain('no ruleset was applied');
    expect(text).toContain('[carrier-grade-nat]');
    expect(text).toContain('100.83.4.17');
  });
});
