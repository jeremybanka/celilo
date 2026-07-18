import { describe, expect, test } from 'bun:test';
import { buildDnatArgs, buildForwardArgs } from './iptables-rules';
import { type FirewallRenderState, type PortForward, renderRuleset } from './ruleset-renderer';

const EXT: FirewallRenderState = {
  natIp: '192.168.0.253',
  externalIface: { name: 'eth0', ip: '100.100.0.100' },
};
const UPSTREAM: FirewallRenderState = { natIp: '192.168.0.253', externalIface: null };

function fw(partial: Partial<PortForward> = {}): PortForward {
  return {
    internalIp: '10.0.20.5',
    port: 443,
    protocol: 'TCP',
    description: 'test',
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
    expect(out).not.toContain('MASQUERADE'); // but no NAT (the upstream does that)
  });

  test('no egress iface at all → no egress allow', () => {
    const out = renderRuleset([], UPSTREAM);
    expect(out).toContain('-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT');
    expect(out).not.toContain('-o eth0 -j ACCEPT');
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
      externalIp: '100.100.0.100',
      protocol: 'TCP',
      port: 443,
      destIp: '10.0.20.5',
    }).replace(/^-t nat /, '');
    expect(out).toContain(expected);
    expect(expected).toBe(
      '-A PREROUTING -i eth0 -d 100.100.0.100 -p tcp --dport 443 -j DNAT --to-destination 10.0.20.5:443',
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
