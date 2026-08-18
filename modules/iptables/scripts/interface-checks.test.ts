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
  assessInterfaces,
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

/**
 * §8 — what celilo DOES about an interface it cannot account for.
 *
 * There is no policy toggle. The response follows from what celilo knows, and
 * the two cases are deliberately asymmetric:
 *
 *   no baseline  ignorance   → refuse, touch nothing
 *   baseline     evidence    → disable the thing that appeared
 */
describe('§8 — the onboarding / baseline split', () => {
  const withAlien = table(
    ['eth0', '192.168.0.254'], // declared: internal
    ['eth1', '10.0.10.1'], // declared: dmz
    ['wg0', '10.255.255.1'], // NOT declared
  );

  test('§8.1 — onboarding REFUSES and nothing is marked for disabling', () => {
    const a = assessInterfaces({
      interfaceTable: withAlien,
      declaredZones: DECLARED,
      baseline: null,
    });
    expect(codes(a.findings)).toContain('unaccounted-interfaces');
    // The load-bearing half: celilo does not act on a box it does not
    // understand. Refusing AND disabling would be the worst of both.
    expect(a.toDisable).toEqual([]);
    expect(a.clean).toBe(false);
  });

  test('§8.1 — the refusal names every unaccounted interface, by name and address', () => {
    const a = assessInterfaces({
      interfaceTable: withAlien,
      declaredZones: [{ zone: 'internal', subnet: '192.168.0.0/24' }],
      baseline: null,
    });
    const f = a.findings.find((x) => x.code === 'unaccounted-interfaces');
    expect(f?.interfaces).toEqual(['eth1 (10.0.10.1)', 'wg0 (10.255.255.1)']);
    expect(f?.message).toContain('nothing was applied');
  });

  test('§8.6 — after a baseline, a NEW alien interface is disabled and does NOT refuse', () => {
    const a = assessInterfaces({
      interfaceTable: withAlien,
      declaredZones: DECLARED,
      baseline: ['eth0', 'eth1'], // wg0 was not here when the box was signed off
    });
    expect(codes(a.findings)).not.toContain('unaccounted-interfaces');
    expect(a.toDisable).toEqual([{ name: 'wg0', ip: '10.255.255.1' }]);
  });

  test('§8.12 — an interface IN the baseline is never disabled, even if it turns alien', () => {
    // A declaration change is an operator act, not evidence that a physical leg
    // became hostile. The baseline is what "known good" means.
    const a = assessInterfaces({
      interfaceTable: withAlien,
      declaredZones: [{ zone: 'internal', subnet: '192.168.0.0/24' }], // dmz un-declared
      baseline: ['eth0', 'eth1', 'wg0'],
    });
    expect(a.toDisable).toEqual([]);
    expect(codes(a.findings)).not.toContain('unaccounted-interfaces');
  });

  /**
   * §8.14 — PROVE THE SPLIT. One interface, two states, opposite outcomes.
   *
   * This is the whole of D5 in a single assertion pair. If a refactor ever
   * collapses the two branches, this fails rather than one of them silently
   * winning.
   */
  test('§8.14: the SAME alien interface errors at onboarding and is disabled after a baseline', () => {
    const input = { interfaceTable: withAlien, declaredZones: DECLARED };

    const onboarding = assessInterfaces({ ...input, baseline: null });
    const established = assessInterfaces({ ...input, baseline: ['eth0', 'eth1'] });

    // Opposite outcomes, same input.
    expect(codes(onboarding.findings)).toContain('unaccounted-interfaces');
    expect(onboarding.toDisable).toEqual([]);

    expect(codes(established.findings)).not.toContain('unaccounted-interfaces');
    expect(established.toDisable.map((i) => i.name)).toEqual(['wg0']);
  });

  test('§8.5 — a clean box reports the names to record, and only when clean', () => {
    const clean = assessInterfaces({
      interfaceTable: table(['eth0', '192.168.0.254'], ['eth1', '10.0.10.1']),
      declaredZones: DECLARED,
      baseline: null,
    });
    expect(clean.clean).toBe(true);
    expect(clean.interfaceNames).toEqual(['eth0', 'eth1']);

    // Anything unaccounted for, and there is nothing to record.
    expect(
      assessInterfaces({ interfaceTable: withAlien, declaredZones: DECLARED, baseline: null })
        .clean,
    ).toBe(false);
  });

  test('§8.5 — a blocking finding also prevents a baseline, even with no alien legs', () => {
    // A carrier leg is not alien (it is simply unroutable), but celilo still
    // does not understand the box, so it must not sign it off as known-good.
    const a = assessInterfaces({
      interfaceTable: table(['eth0', '192.168.0.254'], ['eth9', '100.83.4.17']),
      declaredZones: DECLARED,
      baseline: null,
    });
    expect(a.clean).toBe(false);
  });

  test('loopback is neither recorded nor disabled', () => {
    const a = assessInterfaces({
      interfaceTable: table(['lo', '127.0.0.1'], ['eth0', '192.168.0.254']),
      declaredZones: DECLARED,
      baseline: ['eth0'],
    });
    expect(a.toDisable).toEqual([]);
    expect(a.interfaceNames).toEqual(['eth0']);
  });
});

describe('D11 — the default route must leave through internal or external', () => {
  const legs = table(['eth0', '192.168.0.254'], ['eth1', '10.0.10.1'], ['eth2', '203.0.113.100']);

  test('on the internal leg: no finding — the downstream shape', () => {
    const a = assessInterfaces({
      interfaceTable: legs,
      declaredZones: DECLARED,
      defaultRouteInterface: 'eth0',
      baseline: null,
    });
    expect(codes(a.findings)).not.toContain('default-route-off-edge');
  });

  test('on the external leg: no finding — the owns-its-WAN shape', () => {
    const a = assessInterfaces({
      interfaceTable: legs,
      declaredZones: DECLARED,
      defaultRouteInterface: 'eth2',
      baseline: null,
    });
    expect(codes(a.findings)).not.toContain('default-route-off-edge');
  });

  test('on a separately declared upstream transit leg: no finding', () => {
    const a = assessInterfaces({
      interfaceTable: table(
        ['eth0', '192.168.0.35'],
        ['eth1', '10.77.20.1'],
        ['eth2', '10.77.30.1'],
      ),
      declaredZones: [
        { zone: 'upstream', subnet: '192.168.0.0/24' },
        { zone: 'internal', subnet: '10.77.20.0/24' },
        { zone: 'dmz', subnet: '10.77.30.0/24' },
      ],
      upstreamZone: 'upstream',
      defaultRouteInterface: 'eth0',
      baseline: null,
    });
    expect(codes(a.findings)).not.toContain('default-route-off-edge');
  });

  test('protected internal does not become an implicit uplink when upstream is separate', () => {
    const a = assessInterfaces({
      interfaceTable: table(['eth0', '192.168.0.35'], ['eth1', '10.77.20.1']),
      declaredZones: [
        { zone: 'upstream', subnet: '192.168.0.0/24' },
        { zone: 'internal', subnet: '10.77.20.0/24' },
      ],
      upstreamZone: 'upstream',
      defaultRouteInterface: 'eth1',
      baseline: null,
    });
    expect(codes(a.findings)).toContain('default-route-off-edge');
  });

  test('on a segmented zone: blocking, naming the leg', () => {
    const a = assessInterfaces({
      interfaceTable: legs,
      declaredZones: DECLARED,
      defaultRouteInterface: 'eth1',
      baseline: null,
    });
    const f = a.findings.find((x) => x.code === 'default-route-off-edge');
    expect(f?.severity).toBe('error');
    expect(f?.message).toContain('eth1');
  });

  test('not measured is not checked — an absent reading is not evidence', () => {
    const a = assessInterfaces({
      interfaceTable: legs,
      declaredZones: DECLARED,
      baseline: null,
    });
    expect(codes(a.findings)).not.toContain('default-route-off-edge');
  });
});

/**
 * Regressions from the first run against a REAL firewall.
 *
 * Both of these were invisible to every unit test before them, because the
 * fixtures gave each interface exactly one address. A real leg does not: eth2
 * came back three times, holding its own address plus the natIp and a service
 * ingress that `ensureIpAssigned` had added.
 */
describe('an interface with several addresses is still ONE interface', () => {
  const multiAddressed = [
    '1: eth0  inet 192.168.0.254/24 scope global eth0',
    '2: eth1  inet 10.0.10.1/24 scope global eth1',
    '3: eth1  inet 10.0.10.253/24 scope global eth1', // the natIp
    '4: eth1  inet 10.0.10.9/24 scope global eth1', // a dedicated ingress
  ].join('\n');

  test('the baseline records each name once', () => {
    // Recorded raw, this read `eth0, eth1, eth1, eth1`.
    const a = assessInterfaces({
      interfaceTable: multiAddressed,
      declaredZones: DECLARED,
      baseline: null,
    });
    expect(a.interfaceNames).toEqual(['eth0', 'eth1']);
  });

  test('an interface with two unattributable addresses is disabled once', () => {
    const a = assessInterfaces({
      interfaceTable: [
        '1: eth0  inet 192.168.0.254/24 scope global eth0',
        '2: wg0   inet 10.255.255.1/24 scope global wg0',
        '3: wg0   inet 10.255.255.2/24 scope global wg0',
      ].join('\n'),
      declaredZones: DECLARED,
      baseline: ['eth0'],
    });
    expect(a.toDisable).toEqual([{ name: 'wg0', ip: '10.255.255.1' }]);
  });
});

describe('an address that is wrong, not merely undeclared', () => {
  const LINK_LOCAL = table(['eth9', '169.254.12.34']);

  test('names the actual fault instead of asking for a zone declaration', () => {
    const findings = checkInterfaces({ interfaceTable: LINK_LOCAL, declaredZones: DECLARED });
    const invalid = findings.find((f) => f.code === 'invalid-interface-address');
    expect(invalid).toBeDefined();
    expect(invalid?.message).toContain('DHCP');
    // The whole point: the advice that cannot be followed must be GONE.
    expect(invalid?.message).not.toContain('Declare a zone');
  });

  test('it is not ALSO reported as merely unaccounted for', () => {
    // Two findings saying different things about one interface, one of them
    // impossible to act on, is what this replaced.
    const findings = checkInterfaces({ interfaceTable: LINK_LOCAL, declaredZones: DECLARED });
    const assessed = assessInterfaces({
      interfaceTable: LINK_LOCAL,
      declaredZones: DECLARED,
      baseline: null,
    });
    expect(findings.some((f) => f.code === 'unaccounted-interfaces')).toBe(false);
    expect(assessed.findings.some((f) => f.code === 'unaccounted-interfaces')).toBe(false);
    expect(assessed.findings.some((f) => f.code === 'invalid-interface-address')).toBe(true);
  });

  test('onboarding refuses on it', () => {
    const assessed = assessInterfaces({
      interfaceTable: LINK_LOCAL,
      declaredZones: DECLARED,
      baseline: null,
    });
    expect(blockingInterfaceFindings(assessed.findings).length).toBeGreaterThan(0);
    expect(assessed.clean).toBe(false);
  });

  test('a KNOWN leg that loses its lease warns rather than blocking every converge', () => {
    // The transient case. Blocking here would mean a DHCP hiccup on one leg
    // stops all firewall work on the box, and the baseline already keeps the
    // interface up, so refusing protects nothing.
    const assessed = assessInterfaces({
      interfaceTable: LINK_LOCAL,
      declaredZones: DECLARED,
      baseline: ['eth9'],
    });
    expect(assessed.findings.some((f) => f.code === 'invalid-interface-address')).toBe(true);
    expect(blockingInterfaceFindings(assessed.findings)).toEqual([]);
    expect(assessed.toDisable).toEqual([]);
  });

  test('a legitimate private address is undeclared, not invalid', () => {
    // RFC 1918 must NOT be swept in: it is a normal thing for a leg to hold.
    const findings = checkInterfaces({
      interfaceTable: table(['eth9', '172.31.99.1']),
      declaredZones: DECLARED,
    });
    expect(findings.some((f) => f.code === 'invalid-interface-address')).toBe(false);
  });
});
