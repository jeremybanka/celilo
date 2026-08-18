import { describe, expect, test } from 'bun:test';
import { blockingFindings, checkRenderedSet, formatConvergeRefusal } from './ruleset-checks';
import { type FirewallRenderState, renderRuleset } from './ruleset-renderer';

const TIERS = [
  { name: 'dmz', subnet: '10.0.10.0/24' },
  { name: 'app', subnet: '10.0.20.0/24' },
  { name: 'secure', subnet: '10.0.30.0/24' },
];
const MGMT = '10.0.120.0/24';

/** A downstream firewall rendering everything it should. */
const HEALTHY: FirewallRenderState = {
  natIp: '192.168.0.253',
  externalIface: null,
  egressIface: 'vlan192',
  zoneTiers: TIERS,
  trustedSubnets: [MGMT],
  controlPlaneSubnet: MGMT,
};

function check(state: FirewallRenderState) {
  return checkRenderedSet(renderRuleset([], state), state);
}

function codes(state: FirewallRenderState) {
  return check(state).map((f) => f.code);
}

describe('checkRenderedSet — a correct rendered set is silent', () => {
  test('downstream firewall with translated zones and a reachable control plane', () => {
    expect(check(HEALTHY)).toEqual([]);
  });

  test('leaf firewall with a blanket WAN MASQUERADE', () => {
    expect(
      check({
        ...HEALTHY,
        externalIface: { name: 'eth0', ip: '203.0.113.100' },
        egressIface: 'eth0',
      }),
    ).toEqual([]);
  });

  test('a firewall permitting no egress at all has nothing to translate', () => {
    expect(codes({ ...HEALTHY, egressIface: undefined })).not.toContain(
      'egress-without-translation',
    );
  });
});

describe('checkRenderedSet — firewall host SSH isolation', () => {
  const WITH_DATA_PLANE_LEG: FirewallRenderState = {
    ...HEALTHY,
    sshRestrictedIfaces: ['eth4'],
  };

  test('a data-plane interface SSH deny is silent', () => {
    expect(check(WITH_DATA_PLANE_LEG)).toEqual([]);
  });

  test('a missing data-plane interface SSH deny blocks the apply', () => {
    const rendered = renderRuleset([], WITH_DATA_PLANE_LEG).replace(
      '-A INPUT -i eth4 -p tcp --dport 22 -j DROP\n',
      '',
    );
    const finding = checkRenderedSet(rendered, WITH_DATA_PLANE_LEG).find(
      (candidate) => candidate.code === 'host-ssh-isolation-missing',
    );
    expect(finding?.severity).toBe('error');
    expect(finding?.message).toContain('eth4');
  });

  test('a broader disabled-interface INPUT deny also satisfies the property', () => {
    const state = {
      ...WITH_DATA_PLANE_LEG,
      disabledIfaces: ['eth4'],
    };
    expect(check(state)).toEqual([]);
  });
});

describe('checkRenderedSet — egress without translation', () => {
  // The outage, caught at the render rather than three failures downstream.
  test('fires on the pre-fix downstream ruleset (egress permitted, no POSTROUTING)', () => {
    const preFix = [
      '*nat',
      'COMMIT',
      '*filter',
      '-A FORWARD -o vlan192 -j ACCEPT',
      ...TIERS.map((t) => `-A FORWARD -s ${MGMT} -d ${t.subnet} -j ACCEPT`),
      'COMMIT',
      '',
    ].join('\n');
    const findings = checkRenderedSet(preFix, HEALTHY);
    expect(findings).toHaveLength(1);
    expect(findings[0].code).toBe('egress-without-translation');
    expect(findings[0].severity).toBe('error');
    // Every network behind the firewall, control plane included — not just the
    // data-plane tiers. On a downstream firewall the egress leg is the LAN leg,
    // so an untranslated control plane cannot be answered by a LAN host either.
    expect(new Set(findings[0].subnets)).toEqual(new Set([...TIERS.map((t) => t.subnet), MGMT]));
  });

  test('fires for the ONE zone a translation misses, naming only that subnet', () => {
    // The D1 risk made checkable: a zone that exists but whose translation was
    // dropped is reported rather than shipped as a silent hole.
    const rendered = renderRuleset([], HEALTHY).replace(
      '-A POSTROUTING -s 10.0.20.0/24 -o vlan192 -j MASQUERADE\n',
      '',
    );
    const findings = checkRenderedSet(rendered, HEALTHY);
    expect(findings).toHaveLength(1);
    expect(findings[0].subnets).toEqual(['10.0.20.0/24']);
  });

  test('fires when egress is permitted and NO network behind the firewall is known', () => {
    // Nothing to translate for, so the renderer emits no POSTROUTING at all and
    // everything behind this firewall leaves un-SNAT'd. Reported rather than
    // rendered as a silent hole.
    const state = {
      ...HEALTHY,
      zoneTiers: [],
      trustedSubnets: [],
      controlPlaneSubnet: undefined,
    };
    const findings = checkRenderedSet(renderRuleset([], state), state);
    expect(findings.map((f) => f.code)).toContain('egress-without-translation');
  });

  test('the control plane and a trusted source are translated, so neither is flagged', () => {
    // The gap this closes: with only the tiers translated, 10.0.120.0/24 and the
    // admin VPN could reach a LAN host and never be answered.
    const state: FirewallRenderState = {
      ...HEALTHY,
      trustedSubnets: [MGMT, '10.255.255.0/24'],
      egressIp: '192.168.0.254',
    };
    expect(checkRenderedSet(renderRuleset([], state), state)).toEqual([]);
  });
});

describe('checkRenderedSet — downstream uplink isolation', () => {
  const LAN = '192.168.0.0/24';
  const DOWNSTREAM_WITH_LAN: FirewallRenderState = {
    ...HEALTHY,
    egressIp: '192.168.0.254',
    frontedSubnets: [MGMT, LAN],
    trustedSubnets: [MGMT, LAN],
  };

  test('a correctly ordered destination deny is silent', () => {
    expect(check(DOWNSTREAM_WITH_LAN)).toEqual([]);
  });

  test('fires when one segmented tier lacks its uplink-network deny', () => {
    const missing = TIERS[1].subnet;
    const rendered = renderRuleset([], DOWNSTREAM_WITH_LAN).replace(
      `-A FORWARD -s ${missing} -d ${LAN} -j DROP\n`,
      '',
    );
    const finding = checkRenderedSet(rendered, DOWNSTREAM_WITH_LAN).find(
      (candidate) => candidate.code === 'uplink-isolation-missing',
    );
    expect(finding?.severity).toBe('error');
    expect(finding?.subnets).toEqual([missing]);
  });

  test('fires when a trusted fronted internal subnet lacks its uplink-network deny', () => {
    const rendered = renderRuleset([], DOWNSTREAM_WITH_LAN).replace(
      `-A FORWARD -s ${MGMT} -d ${LAN} -j DROP\n`,
      '',
    );
    const finding = checkRenderedSet(rendered, DOWNSTREAM_WITH_LAN).find(
      (candidate) => candidate.code === 'uplink-isolation-missing',
    );
    expect(finding?.severity).toBe('error');
    expect(finding?.subnets).toEqual([MGMT]);
  });

  test('fires when the deny exists only after the broad egress allow', () => {
    const tier = TIERS[0].subnet;
    const deny = `-A FORWARD -s ${tier} -d ${LAN} -j DROP`;
    const allow = '-A FORWARD -o vlan192 -j ACCEPT';
    const rendered = renderRuleset([], DOWNSTREAM_WITH_LAN)
      .replace(`${deny}\n`, '')
      .replace(`${allow}\n`, `${allow}\n${deny}\n`);
    const finding = checkRenderedSet(rendered, DOWNSTREAM_WITH_LAN).find(
      (candidate) => candidate.code === 'uplink-isolation-missing',
    );
    expect(finding?.subnets).toEqual([tier]);
  });

  test('leaf firewalls do not require a private-uplink deny', () => {
    const leaf = {
      ...DOWNSTREAM_WITH_LAN,
      externalIface: { name: 'eth0', ip: '203.0.113.100' },
      egressIface: 'eth0',
    };
    expect(codes(leaf)).not.toContain('uplink-isolation-missing');
  });
});

describe('checkRenderedSet — control-plane reachability', () => {
  test('fires when trustedSubnets omits the control plane (the other half of the outage)', () => {
    const state = { ...HEALTHY, trustedSubnets: ['192.168.0.0/24'] };
    const findings = checkRenderedSet(renderRuleset([], state), state);
    const cp = findings.find((f) => f.code === 'control-plane-unreachable');
    expect(cp?.severity).toBe('error');
    expect(cp?.subnets).toEqual(TIERS.map((t) => t.subnet));
  });

  test('an unknown control plane is a DISTINCT finding, and a warning not a block', () => {
    const state = { ...HEALTHY, controlPlaneSubnet: undefined };
    const findings = checkRenderedSet(renderRuleset([], state), state);
    expect(findings.map((f) => f.code)).toEqual(['control-plane-unknown']);
    expect(blockingFindings(findings)).toEqual([]);
  });

  test('no zones to manage → nothing to be unreachable from', () => {
    const state = { ...HEALTHY, zoneTiers: [], egressIface: undefined };
    expect(checkRenderedSet(renderRuleset([], state), state)).toEqual([]);
  });
});

describe('formatConvergeRefusal', () => {
  test('names the firewall, the failed property, and the offending subnets', () => {
    // Pinned so a later refactor cannot reduce this to "converge failed" — the
    // incident's whole cost was a failure that named nothing.
    const state = { ...HEALTHY, trustedSubnets: ['192.168.0.0/24'] };
    const findings = checkRenderedSet(renderRuleset([], state), state);
    const msg = formatConvergeRefusal('192.168.0.254', blockingFindings(findings), []);
    expect(msg).toContain('192.168.0.254');
    expect(msg).toContain('control-plane-unreachable');
    for (const tier of TIERS) expect(msg).toContain(tier.subnet);
  });

  test('lists the unattributable rules verbatim and how to resolve them', () => {
    const msg = formatConvergeRefusal(
      '192.168.0.254',
      [],
      ['nat -A POSTROUTING -s 10.0.10.0/24 -o vlan192 -j MASQUERADE'],
    );
    expect(msg).toContain('-A POSTROUTING -s 10.0.10.0/24 -o vlan192 -j MASQUERADE');
    expect(msg).toContain('force');
  });
});
