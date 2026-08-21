import { describe, expect, test } from 'bun:test';
import { buildDnatArgs, buildForwardArgs } from './iptables-rules';
import {
  type FirewallRenderState,
  type PortForward,
  renderRuleset,
  subnetsNeedingTranslation,
} from './ruleset-renderer';

const EXT: FirewallRenderState = {
  natIp: '192.168.0.253',
  externalIface: { name: 'eth0', ip: '203.0.113.100' },
};
const UPSTREAM: FirewallRenderState = { natIp: '192.168.0.253', externalIface: null };

function fw(partial: Partial<PortForward> = {}): PortForward {
  return {
    internalIp: '10.0.20.5',
    port: 443,
    protocol: 'TCP',
    description: 'test',
    registeredBy: 'caddy',
    ...partial,
  };
}

describe('renderRuleset — structure', () => {
  test('emits a valid iptables-restore skeleton (nat + filter, chain policies, COMMIT)', () => {
    const out = renderRuleset([], EXT);
    expect(out).toContain('*nat');
    expect(out).toContain(':PREROUTING ACCEPT [0:0]');
    expect(out).toContain(':POSTROUTING ACCEPT [0:0]');
    expect(out).toContain('*filter');
    expect(out).toContain(':FORWARD DROP [0:0]'); // grown-up deny-by-default
    expect(out).toContain(':INPUT ACCEPT [0:0]'); // firewall host INPUT stays open (SSH mgmt)
    expect(out.match(/^COMMIT$/gm)).toHaveLength(2); // one per table
    expect(out.endsWith('\n')).toBe(true);
  });

  test('default-DROP base allows: established/related + egress on the external iface', () => {
    const out = renderRuleset([], EXT);
    expect(out).toContain('-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT');
    expect(out).toContain('-A FORWARD -o eth0 -j ACCEPT'); // egress
  });

  test('downstream firewall (no external iface) still allows egress via the uplink', () => {
    // No external edge, but egressIface = the default-route uplink toward the
    // upstream firewall — without this, default-DROP blocks caddy's ACME/DNS.
    const out = renderRuleset([], { ...UPSTREAM, egressIface: 'eth1' });
    expect(out).toContain('-A FORWARD -o eth1 -j ACCEPT'); // egress on the uplink
  });

  test('no egress iface at all → no egress allow', () => {
    const out = renderRuleset([], UPSTREAM);
    expect(out).toContain('-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT');
    expect(out).not.toContain('-o eth0 -j ACCEPT');
  });

  test('blocks host SSH only on declared data-plane interfaces', () => {
    const out = renderRuleset([], {
      ...UPSTREAM,
      sshRestrictedIfaces: ['eth4', 'eth4'],
    });
    expect(out).toContain('-A INPUT -i eth4 -p tcp --dport 22 -j DROP');
    expect(out.match(/^-A INPUT -i eth4 -p tcp --dport 22 -j DROP$/gm)).toHaveLength(1);
    expect(out).not.toContain('-A INPUT -i eth0 -p tcp --dport 22 -j DROP');
    expect(out).not.toContain('-A INPUT -i eth1 -p tcp --dport 22 -j DROP');
  });

  test('an already-disabled interface needs no redundant SSH-specific deny', () => {
    const out = renderRuleset([], {
      ...UPSTREAM,
      disabledIfaces: ['eth4'],
      sshRestrictedIfaces: ['eth4'],
    });
    expect(out).toContain('-A INPUT -i eth4 -j DROP');
    expect(out).not.toContain('-A INPUT -i eth4 -p tcp --dport 22 -j DROP');
  });
});

// The outage. A DOWNSTREAM firewall (no WAN of its own, default route via an
// upstream router) rendered `-A FORWARD -o <uplink> -j ACCEPT` and NO
// POSTROUTING at all, on the assumption that "upstream does it". A consumer ISP
// router does not: it NATs its own LAN and knows nothing of the zone subnets, so
// zone traffic left with un-SNAT'd sources and was never answered. Permission
// and translation are emitted together or neither.
describe('renderRuleset — egress translation (openspec/changes/firewall-converge-safety)', () => {
  const TIERS = [
    { name: 'dmz', subnet: '10.0.10.0/24' },
    { name: 'app', subnet: '10.0.20.0/24' },
    { name: 'secure', subnet: '10.0.30.0/24' },
  ];
  const DOWNSTREAM: FirewallRenderState = {
    ...UPSTREAM,
    egressIface: 'vlan192',
    zoneTiers: TIERS,
  };

  test('downstream: every zone permitted to egress is translated out the uplink', () => {
    const out = renderRuleset([], DOWNSTREAM);
    expect(out).toContain('-A FORWARD -o vlan192 -j ACCEPT'); // permitted…
    for (const tier of TIERS) {
      // …and made answerable, one scoped translation per zone subnet.
      expect(out).toContain(`-A POSTROUTING -s ${tier.subnet} -o vlan192 -j MASQUERADE`);
    }
  });

  test('downstream: segmented zones cannot initiate into the private uplink network', () => {
    const lan = '192.168.0.0/24';
    const out = renderRuleset([], {
      ...DOWNSTREAM,
      egressIp: '192.168.0.254',
      upstreamSubnet: lan,
      frontedSubnets: TIERS.map((tier) => tier.subnet),
      trustedSubnets: [lan],
    });

    for (const tier of TIERS) {
      const deny = `-A FORWARD -s ${tier.subnet} -d ${lan} -j DROP`;
      expect(out).toContain(deny);
      expect(out.indexOf(deny)).toBeLessThan(out.indexOf('-A FORWARD -o vlan192 -j ACCEPT'));
    }
    expect(out).not.toContain(`-A POSTROUTING -s ${lan} -o vlan192 -j MASQUERADE`);
  });

  test('downstream: return traffic is accepted before uplink-network isolation', () => {
    const lan = '192.168.0.0/24';
    const out = renderRuleset([], {
      ...DOWNSTREAM,
      egressIp: '192.168.0.254',
      upstreamSubnet: lan,
      trustedSubnets: [lan],
    });
    const established = '-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT';
    const deny = `-A FORWARD -s ${TIERS[0].subnet} -d ${lan} -j DROP`;
    expect(out.indexOf(established)).toBeLessThan(out.indexOf(deny));
  });

  test('downstream: zone trust does not bypass private uplink isolation', () => {
    const lan = '192.168.0.0/24';
    const trustedTier = TIERS[0].subnet;
    const out = renderRuleset([], {
      ...DOWNSTREAM,
      egressIp: '192.168.0.254',
      upstreamSubnet: lan,
      trustedSubnets: [lan, trustedTier],
    });
    expect(out).toContain(`-A FORWARD -s ${trustedTier} -d ${lan} -j DROP`);
    expect(out).toContain('-A FORWARD -o vlan192 -j ACCEPT');
  });

  test('downstream: a trusted fronted internal subnet is isolated from the uplink LAN', () => {
    const lan = '192.168.0.0/24';
    const internal = '10.77.20.0/24';
    const out = renderRuleset([], {
      ...DOWNSTREAM,
      egressIp: '192.168.0.254',
      upstreamSubnet: lan,
      frontedSubnets: [internal, ...TIERS.map((tier) => tier.subnet)],
      trustedSubnets: [internal],
    });
    const deny = `-A FORWARD -s ${internal} -d ${lan} -j DROP`;
    expect(out).toContain(deny);
    expect(out.indexOf(deny)).toBeLessThan(out.indexOf('-A FORWARD -o vlan192 -j ACCEPT'));
  });

  test('downstream: a tuple-scoped upstream exception precedes the broad isolation deny', () => {
    const lan = '192.168.0.0/24';
    const internal = '10.77.20.0/24';
    const allow = '-A FORWARD -s 10.77.20.32/32 -d 192.168.0.1/32 -p tcp --dport 443 -j ACCEPT';
    const deny = `-A FORWARD -s ${internal} -d ${lan} -j DROP`;
    const out = renderRuleset([], {
      ...DOWNSTREAM,
      egressIp: '192.168.0.35',
      upstreamSubnet: lan,
      frontedSubnets: [internal],
      upstreamAccessRules: [
        {
          source: '10.77.20.32/32',
          destination: '192.168.0.1/32',
          protocol: 'TCP',
          port: 443,
        },
      ],
    });

    expect(out).toContain(allow);
    expect(out.indexOf(allow)).toBeLessThan(out.indexOf(deny));
    expect(out).not.toContain(`-A FORWARD -s ${internal} -d ${lan} -j ACCEPT`);
  });

  test('downstream: no configured exception leaves upstream isolation unchanged', () => {
    const out = renderRuleset([], {
      ...DOWNSTREAM,
      egressIp: '192.168.0.35',
      upstreamSubnet: '192.168.0.0/24',
      frontedSubnets: ['10.77.20.0/24'],
    });
    expect(out).not.toMatch(/-d 192\.168\.0\.1\/32 .*--dport 443 -j ACCEPT/);
  });

  test('downstream: translation is SCOPED to the zone subnets, never a blanket MASQUERADE', () => {
    // A blanket `-o <uplink> -j MASQUERADE` would also rewrite LAN-to-LAN
    // traffic crossing the firewall (D1).
    const out = renderRuleset([], DOWNSTREAM);
    expect(out).not.toContain('-A POSTROUTING -o vlan192 -j MASQUERADE');
  });

  test('leaf: unchanged — one blanket MASQUERADE on the external edge, no scoped rules', () => {
    const out = renderRuleset([], { ...EXT, egressIface: 'eth0', zoneTiers: TIERS });
    expect(out).toContain('-A POSTROUTING -o eth0 -j MASQUERADE');
    expect(out).not.toContain('-A POSTROUTING -s 10.0.10.0/24');
    expect(out).not.toContain('-j DROP');
  });

  test('the leaf and downstream paths never both fire for the same traffic', () => {
    // Structurally exclusive: an external edge takes the blanket rule, its
    // absence takes the scoped ones. Two translations of one flow would double-
    // NAT it, so this is pinned rather than left to the reader.
    const masqOf = (state: FirewallRenderState) =>
      renderRuleset([], state)
        .split('\n')
        .filter((l) => l.includes('MASQUERADE'));
    expect(masqOf({ ...EXT, egressIface: 'eth0', zoneTiers: TIERS })).toHaveLength(1);
    expect(masqOf(DOWNSTREAM)).toHaveLength(TIERS.length);
  });

  test('downstream with no egress iface: nothing permitted, so nothing translated', () => {
    const out = renderRuleset([], { ...UPSTREAM, zoneTiers: TIERS });
    expect(out).not.toContain('MASQUERADE');
    expect(out).not.toContain('-j ACCEPT\n-A FORWARD -o');
  });

  // On a downstream firewall the egress leg IS the LAN leg, so the rule that
  // carries a network to the internet is the same rule that carries it to a
  // host on the LAN. Translating only the data-plane tiers left the control
  // plane and the admin VPN able to SEND to a LAN device and never be answered:
  // the device replies to its own gateway — the operator's ISP router — which
  // knows nothing of 10-space.
  describe('every network behind the firewall, not just the tiers', () => {
    const MGMT = '10.0.120.0/24';
    const VPN = '10.255.255.0/24';
    const LAN = '192.168.0.0/24';
    // The firewall's OWN address on the network it egresses through — the
    // exclusion is derived from this by containment, not declared.
    const LAN_IP = '192.168.0.254';
    const full: FirewallRenderState = {
      ...DOWNSTREAM,
      controlPlaneSubnet: MGMT,
      trustedSubnets: [MGMT, VPN],
      egressIp: LAN_IP,
    };

    test('translates the control plane and a registered trusted source too', () => {
      const out = renderRuleset([], full);
      for (const subnet of [...TIERS.map((t) => t.subnet), MGMT, VPN]) {
        expect(out).toContain(`-A POSTROUTING -s ${subnet} -o vlan192 -j MASQUERADE`);
      }
    });

    test('never translates the network it egresses through', () => {
      // A host there is already routable from there; SNAT'ing it to the firewall
      // would rewrite that traffic for nothing (D1). Discovered by containment
      // from the firewall's own address, not from a configured subnet.
      expect(renderRuleset([], full)).not.toContain(`-A POSTROUTING -s ${LAN} -o vlan192`);
    });

    test('a subnet reachable by two routes is translated once', () => {
      // The control plane arrives both as `controlPlaneSubnet` and (derived)
      // in `trustedSubnets`; two identical MASQUERADE rules is a rendering bug.
      const masq = renderRuleset([], full)
        .split('\n')
        .filter((l) => l.includes(`-s ${MGMT} `) && l.includes('MASQUERADE'));
      expect(masq).toHaveLength(1);
    });

    test('subnetsNeedingTranslation is the exact set, so the checks can reuse it', () => {
      expect(new Set(subnetsNeedingTranslation(full))).toEqual(
        new Set([...TIERS.map((t) => t.subnet), MGMT, VPN]),
      );
    });

    // Declaring `network.<zone>.subnet` is enough — no module has to register
    // the network for it to be translated. This is what lets an operator cover
    // a zone celilo knows about before the module that owns it is deployed.
    test('a declared zone subnet is translated with no registration at all', () => {
      const declaredOnly: FirewallRenderState = {
        ...DOWNSTREAM,
        trustedSubnets: [],
        controlPlaneSubnet: undefined,
        egressIp: LAN_IP,
        frontedSubnets: [MGMT, VPN],
      };
      const out = renderRuleset([], declaredOnly);
      expect(out).toContain(`-A POSTROUTING -s ${MGMT} -o vlan192 -j MASQUERADE`);
      expect(out).toContain(`-A POSTROUTING -s ${VPN} -o vlan192 -j MASQUERADE`);
    });

    test('a declared zone that is also registered still renders once', () => {
      const both: FirewallRenderState = { ...full, frontedSubnets: [MGMT, VPN] };
      const masq = renderRuleset([], both)
        .split('\n')
        .filter((l) => l.includes(`-s ${VPN} `) && l.includes('MASQUERADE'));
      expect(masq).toHaveLength(1);
    });

    test('the egress network is excluded even when declared as a fronted subnet', () => {
      // The loader now passes EVERY zone subnet including the egress one, so the
      // containment check is the only thing keeping it out.
      const withLan: FirewallRenderState = { ...full, frontedSubnets: [LAN, MGMT] };
      expect(renderRuleset([], withLan)).not.toContain(`-A POSTROUTING -s ${LAN} -o vlan192`);
    });

    test('leaf firewalls are untouched — one blanket rule covers everything', () => {
      const out = renderRuleset([], {
        ...full,
        externalIface: { name: 'eth0', ip: '203.0.113.100' },
        egressIface: 'eth0',
      });
      expect(out.split('\n').filter((l) => l.includes('MASQUERADE'))).toEqual([
        '-A POSTROUTING -o eth0 -j MASQUERADE',
      ]);
    });
  });
});

describe('renderRuleset — zone-tier matrix (default-DROP)', () => {
  const tiered: FirewallRenderState = {
    ...EXT,
    zoneTiers: [
      { name: 'dmz', subnet: '10.0.10.0/24' },
      { name: 'app', subnet: '10.0.20.0/24' },
      { name: 'secure', subnet: '10.0.30.0/24' },
    ],
  };

  test('allows each tier → the next-more-protected tier (adjacent pairs only)', () => {
    const out = renderRuleset([], tiered);
    expect(out).toContain('-A FORWARD -s 10.0.10.0/24 -d 10.0.20.0/24 -j ACCEPT'); // dmz→app
    expect(out).toContain('-A FORWARD -s 10.0.20.0/24 -d 10.0.30.0/24 -j ACCEPT'); // app→secure
    // NOT dmz→secure (non-adjacent) and NOT the reverse direction
    expect(out).not.toContain('-s 10.0.10.0/24 -d 10.0.30.0/24');
    expect(out).not.toContain('-s 10.0.20.0/24 -d 10.0.10.0/24');
  });

  test('no zoneTiers → no inter-tier allows (fail-closed)', () => {
    const out = renderRuleset([], EXT);
    expect(out).not.toContain('-A FORWARD -s ');
  });

  test('trusted internal LAN reaches EVERY segmented zone (celilo control plane)', () => {
    const out = renderRuleset([], { ...tiered, trustedSubnets: ['192.168.0.0/24'] });
    // internal → dmz, app, AND secure (management SSHes to boxes in every zone)
    expect(out).toContain('-A FORWARD -s 192.168.0.0/24 -d 10.0.10.0/24 -j ACCEPT');
    expect(out).toContain('-A FORWARD -s 192.168.0.0/24 -d 10.0.20.0/24 -j ACCEPT');
    expect(out).toContain('-A FORWARD -s 192.168.0.0/24 -d 10.0.30.0/24 -j ACCEPT');
  });

  // `trustedSubnets` stopped being derived from one origin and became a COMPOSED
  // set (control plane + module registrations + operator override). That change
  // is only safe to ship ahead of the modules that contribute if a fleet with no
  // contributors renders exactly what it rendered before — hence byte-identical,
  // not "contains the expected lines".
  test('a single trusted subnet renders byte-identically to the pre-composition output', () => {
    const out = renderRuleset([], { ...tiered, trustedSubnets: ['192.168.0.0/24'] });
    expect(out).toBe(
      [
        '# Managed by celilo — rendered from the port-forward registry. DO NOT EDIT BY HAND:',
        '# the next converge (exposeService / on_consumer_removed) overwrites this file.',
        '*nat',
        ':PREROUTING ACCEPT [0:0]',
        ':INPUT ACCEPT [0:0]',
        ':OUTPUT ACCEPT [0:0]',
        ':POSTROUTING ACCEPT [0:0]',
        '-A POSTROUTING -o eth0 -j MASQUERADE',
        'COMMIT',
        '*filter',
        ':INPUT ACCEPT [0:0]',
        ':FORWARD DROP [0:0]',
        ':OUTPUT ACCEPT [0:0]',
        '-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT',
        '-A FORWARD -o eth0 -j ACCEPT',
        '-A FORWARD -s 192.168.0.0/24 -d 10.0.10.0/24 -j ACCEPT',
        '-A FORWARD -s 192.168.0.0/24 -d 10.0.20.0/24 -j ACCEPT',
        '-A FORWARD -s 192.168.0.0/24 -d 10.0.30.0/24 -j ACCEPT',
        '-A FORWARD -s 10.0.10.0/24 -d 10.0.20.0/24 -j ACCEPT',
        '-A FORWARD -s 10.0.20.0/24 -d 10.0.30.0/24 -j ACCEPT',
        'COMMIT',
        '',
      ].join('\n'),
    );
  });

  test('a subnet contributed twice renders once', () => {
    const out = renderRuleset([], {
      ...tiered,
      trustedSubnets: ['192.168.0.0/24', '192.168.0.0/24'],
    });
    const dmzReach = out
      .split('\n')
      .filter((l) => l === '-A FORWARD -s 192.168.0.0/24 -d 10.0.10.0/24 -j ACCEPT');
    expect(dmzReach).toHaveLength(1);
  });

  // Settled deliberately rather than discovered later: the renderer grants
  // trusted → zone and NOT zone → trusted. Replies are covered by ESTABLISHED,
  // so nothing that works today depends on the reverse; what it would add is a
  // standing inbound path from every managed zone into celilo's control plane,
  // granted implicitly to zones that never asked for it. A zone that genuinely
  // needs to initiate to a management service now has two explicit routes:
  // expose that service, or register the zone as a trusted source. Pinned so a
  // later refactor cannot restore it by accident.
  test('does NOT grant the reverse direction (zone → trusted subnet)', () => {
    const out = renderRuleset([], { ...tiered, trustedSubnets: ['192.168.0.0/24'] });
    expect(out).not.toContain('-d 192.168.0.0/24');
  });

  // `secure-mgmt` is deliberately not a tier — it is not part of the
  // dmz→app→secure data-plane chain. But an admin VPN registered as a trusted
  // source needs to reach celilo-mgr, and the tier matrix cannot express that:
  // on the live firewall the keeper maintained `-i wg0 -d <mgmt subnet>`
  // alongside the three zone rules, and rendering only the tiers would have
  // dropped the VPN's reach to the control plane.
  const mgmt = '10.0.120.0/24';

  test('a trusted source also reaches the control-plane network', () => {
    const out = renderRuleset([], {
      ...tiered,
      trustedSubnets: [mgmt, '10.255.255.0/24'],
      controlPlaneSubnet: mgmt,
    });
    expect(out).toContain(`-A FORWARD -s 10.255.255.0/24 -d ${mgmt} -j ACCEPT`);
  });

  test('the control plane is never rendered as reaching itself', () => {
    const out = renderRuleset([], {
      ...tiered,
      trustedSubnets: [mgmt],
      controlPlaneSubnet: mgmt,
    });
    expect(out).not.toContain(`-s ${mgmt} -d ${mgmt}`);
  });

  // The OTHER half of the outage. `trustedSubnets` came from the internal LAN
  // while celilo-mgr lives on its own control-plane network, so default-DROP cut
  // the control plane off from every zone it manages — and the renderer has no
  // way to notice: it renders exactly what it was handed. Pinned here so the
  // renderer's silence is a known property, and caught by `checkRenderedSet`
  // (ruleset-checks.ts) rather than by an outage.
  test('renders NOTHING reaching the zones when trustedSubnets omits the control plane', () => {
    const out = renderRuleset([], {
      ...tiered,
      trustedSubnets: ['192.168.0.0/24'], // the internal LAN, not where celilo-mgr lives
      controlPlaneSubnet: mgmt,
    });
    for (const tier of tiered.zoneTiers ?? []) {
      expect(out).not.toContain(`-A FORWARD -s ${mgmt} -d ${tier.subnet} -j ACCEPT`);
    }
  });

  test('with only the derived control plane trusted, the output is unchanged', () => {
    // The no-op property again, now that the renderer has a second destination
    // to consider: a fleet with nothing registered renders exactly as before.
    const withControlPlane = renderRuleset([], {
      ...tiered,
      trustedSubnets: [mgmt],
      controlPlaneSubnet: mgmt,
    });
    const without = renderRuleset([], { ...tiered, trustedSubnets: [mgmt] });
    expect(withControlPlane).toBe(without);
  });
});

describe('renderRuleset — direct-external path', () => {
  const out = renderRuleset([fw()], EXT);

  test('MASQUERADEs only on the external interface', () => {
    expect(out).toContain('-A POSTROUTING -o eth0 -j MASQUERADE');
  });

  test('renders the interface-scoped external DNAT identical to buildDnatArgs', () => {
    const expected = buildDnatArgs({
      natIp: '',
      externalIface: 'eth0',
      externalIp: '203.0.113.100',
      protocol: 'TCP',
      port: 443,
      destIp: '10.0.20.5',
    }).replace(/^-t nat /, '');
    expect(out).toContain(expected);
    expect(expected).toBe(
      '-A PREROUTING -i eth0 -d 203.0.113.100 -p tcp --dport 443 -j DNAT --to-destination 10.0.20.5:443',
    );
  });

  test('also renders the natIp DNAT (no -i) for any-zone ingress (ISS-0098)', () => {
    expect(out).toContain(
      '-A PREROUTING -d 192.168.0.253 -p tcp --dport 443 -j DNAT --to-destination 10.0.20.5:443',
    );
  });

  test('renders the dest-based FORWARD allow identical to buildForwardArgs', () => {
    expect(out).toContain(buildForwardArgs({ protocol: 'TCP', port: 443, destIp: '10.0.20.5' }));
    expect(out).toContain('-A FORWARD -d 10.0.20.5 -p tcp --dport 443 -j ACCEPT');
  });
});

describe('renderRuleset — upstream-delegation path (no external iface)', () => {
  const out = renderRuleset([fw()], UPSTREAM);

  test('no MASQUERADE and no interface-scoped DNAT (external is upstream)', () => {
    expect(out).not.toContain('MASQUERADE');
    expect(out).not.toContain('-i eth0');
  });

  test('renders only the natIp DNAT + FORWARD', () => {
    expect(out).toContain(
      '-A PREROUTING -d 192.168.0.253 -p tcp --dport 443 -j DNAT --to-destination 10.0.20.5:443',
    );
    expect(out).toContain('-A FORWARD -d 10.0.20.5 -p tcp --dport 443 -j ACCEPT');
  });
});

describe('renderRuleset — internal ingressIp path (ISS-0156)', () => {
  const out = renderRuleset([fw({ ingressIp: '10.0.10.53', port: 53, protocol: 'UDP' })], EXT);

  test('single DNAT on the ingress IP, no external/natIp DNAT for this forward', () => {
    expect(out).toContain(
      '-A PREROUTING -d 10.0.10.53 -p udp --dport 53 -j DNAT --to-destination 10.0.20.5:53',
    );
    // no external-iface DNAT and no natIp DNAT for the ingress forward
    expect(out).not.toContain(
      '--dport 53 -j DNAT --to-destination 10.0.20.5:53\n-A PREROUTING -d 192.168',
    );
    expect(out).toContain('-A FORWARD -d 10.0.20.5 -p udp --dport 53 -j ACCEPT');
  });
});

describe('renderRuleset — multiple forwards + idempotence', () => {
  test('renders every forward and is deterministic (same input → identical output)', () => {
    const forwards = [
      fw({ port: 80 }),
      fw({ port: 443 }),
      fw({ internalIp: '10.0.20.42', port: 2222 }),
    ];
    const a = renderRuleset(forwards, EXT);
    const b = renderRuleset(forwards, EXT);
    expect(a).toBe(b);
    expect(a).toContain('--dport 80 -j DNAT');
    expect(a).toContain('--dport 443 -j DNAT');
    expect(a).toContain('--to-destination 10.0.20.42:2222');
  });
});

// Ownership is a SET (openspec/changes/consumer-removal-cleanup, D5a): two
// consumers wanting the same forward are two ROWS, so that one leaving cannot
// delete a rule the other still needs. Two rows describe ONE rule, and the
// renderer is where that stops being a duplicate — before this, a second module
// claiming an existing forward silently doubled its DNAT and FORWARD lines.
describe('renderRuleset — a forward owned by two consumers renders once', () => {
  test('identical rules from different owners collapse', () => {
    const shared = { internalIp: '10.0.20.5', port: 443, protocol: 'TCP' as const };
    const one = renderRuleset([fw({ ...shared, registeredBy: 'caddy' })], EXT);
    const two = renderRuleset(
      [
        fw({ ...shared, registeredBy: 'caddy', description: 'caddy' }),
        fw({ ...shared, registeredBy: 'forgejo', description: 'forgejo' }),
      ],
      EXT,
    );

    // Byte-identical: a second claim on an existing forward changes who wants
    // it, never what the box does.
    expect(two).toBe(one);
  });

  test('genuinely different forwards from two owners both render', () => {
    const out = renderRuleset(
      [
        fw({ port: 443, registeredBy: 'caddy' }),
        fw({ port: 2222, internalIp: '10.0.20.42', registeredBy: 'forgejo' }),
      ],
      EXT,
    );
    expect(out).toContain('10.0.20.5');
    expect(out).toContain('10.0.20.42');
  });
});
