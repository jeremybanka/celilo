import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { PortForward, PortForwardStore } from '@celilo/capabilities';
import {
  type FirewallConfig,
  converge,
  createFirewallWithDeps,
  ensureEgressNat,
} from './firewall-functions';

/**
 * A firewall celilo UNDERSTANDS.
 *
 * `declaredZones` covers every leg the mock interface table reports. Without it
 * each leg classifies `alien`, and an alien interface on a box with no recorded
 * baseline refuses the converge — correctly, because that is a firewall celilo
 * has never been told anything about (design D5, amended).
 *
 * The fixture used to omit this and the converge applied anyway, which modelled
 * a box that cannot exist: celilo rendering zone rules for segments it had no
 * declaration for.
 */
const baseConfig = {
  firewallIp: '192.168.0.254',
  natIp: '192.168.0.253',
  upstreamZone: 'internal',
  declaredZones: [
    { zone: 'internal', subnet: '192.168.0.0/24' },
    { zone: 'dmz', subnet: '10.0.10.0/24' },
    { zone: 'app', subnet: '10.0.20.0/24' },
    { zone: 'secure', subnet: '10.0.30.0/24' },
  ],
  // The loader derives this from the same declarations for rendering. Keep the
  // unit fixture honest: declaredZones classifies interfaces; frontedSubnets
  // defines which behind-firewall networks need downstream egress translation.
  frontedSubnets: ['10.0.10.0/24', '10.0.20.0/24', '10.0.30.0/24'],
};

const ipAddrShowExternal = [
  '1: lo    inet 127.0.0.1/8 scope global lo',
  '2: eth0  inet 192.168.0.254/24 scope global eth0',
  '3: eth1  inet 203.0.113.5/24 scope global eth1',
].join('\n');
/**
 * A DOWNSTREAM firewall: RFC1918 legs only, egressing via an upstream router on
 * the internal segment. celilo's own production shape.
 *
 * This used to be loopback alone, which modelled a box that cannot exist — a
 * firewall with no addresses at all, yet a default route on `eth1`. D11 says the
 * default route must leave through `internal` or `external`, and with an empty
 * table there was no `eth1` to classify, so the converge refused. The fixture was
 * wrong, not the invariant.
 */
const ipAddrShowNoExternal = [
  '1: lo    inet 127.0.0.1/8 scope global lo',
  '2: eth0  inet 192.168.0.254/24 scope global eth0',
].join('\n');

/**
 * In-memory PortForwardStore for tests, bound to one consumer — the shape the
 * capability-loader injects (openspec/changes/consumer-removal-cleanup, D2/D5b).
 */
function memStore(
  owner = 'caddy',
): PortForwardStore & { seed: (fw: string, rows: PortForward[]) => void } {
  const rows = new Map<string, PortForward[]>();
  return {
    list: (fw) => rows.get(fw) ?? [],
    replace: (fw, target, ports) => {
      const kept = (rows.get(fw) ?? []).filter(
        (x) =>
          !(
            x.registeredBy === owner &&
            x.internalIp === target.internalIp &&
            x.protocol === target.protocol &&
            (x.ingressIp ?? '') === (target.ingressIp ?? '')
          ),
      );
      rows.set(fw, [
        ...kept,
        ...ports.map((port) => ({
          internalIp: target.internalIp,
          port,
          protocol: target.protocol,
          ingressIp: target.ingressIp,
          description: target.description,
          registeredBy: owner,
        })),
      ]);
    },
    /** Place rows owned by anyone — for the multi-consumer withdrawal cases. */
    seed: (fw, seeded) => rows.set(fw, [...(rows.get(fw) ?? []), ...seeded]),
  };
}

/**
 * What the firewall box currently holds, as the pre-apply diff reads it: the
 * persisted rules.v4, the retained previous render (null = never written, the
 * bootstrap case), and the live kernel table.
 */
interface BoxRulesets {
  persisted?: string;
  previous?: string | null;
  live?: string;
}

function snapshotStdout(box: BoxRulesets): string {
  const previous = box.previous === undefined ? '' : box.previous;
  return [
    '#CELILO-SECTION persisted',
    box.persisted ?? '',
    '#CELILO-SECTION previous',
    ...(previous === null ? [] : ['#CELILO-PREV-PRESENT', previous]),
    '#CELILO-SECTION live',
    box.live ?? box.persisted ?? '',
  ].join('\n');
}

/** Mock runner covering every ssh a converge issues. */
function fwMock(extIface = ipAddrShowExternal, box: BoxRulesets = {}) {
  return createMockRunner([
    // The pre-apply snapshot read. First: its command mentions iptables-save,
    // and must not be answered by a later, looser matcher.
    {
      match: '#CELILO-SECTION',
      result: { ok: true, stdout: snapshotStdout(box), stderr: '' },
    },
    { match: 'ip -o addr show scope global', result: { ok: true, stdout: extIface, stderr: '' } },
    {
      match: 'ip -o addr show to',
      result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' },
    },
    { match: 'ip addr add', result: { ok: true, stdout: '', stderr: '' } },
    {
      // The default route has to belong to the topology the interface table
      // describes. With an external leg it is eth1 (the firewall owns its WAN);
      // without one it is eth0, the internal leg toward the upstream router.
      // D11 permits exactly those two, and a fixture claiming a third was
      // describing a box that could not exist.
      match: 'ip route show default',
      result: {
        ok: true,
        stdout: extIface.includes('203.0.113.5')
          ? 'default via 203.0.113.1 dev eth1'
          : 'default via 192.168.0.1 dev eth0',
        stderr: '',
      },
    },
    { match: 'iptables-restore', result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    {
      match: 'iptables-managed-addresses.sh',
      result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' },
    },
    {
      match: 'celilo-iptables-addresses.service',
      result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' },
    },
    // Isolating an interface that appeared after the baseline (§8.7). Present in
    // the base mock so a test that does NOT expect one fails on the assertion
    // rather than on an unmatched command.
    { match: 'ip link set', result: { ok: true, stdout: '', stderr: '' } },
    // ensureEgressNat's additive MASQUERADE + iptables-save command.
    { match: 'MASQUERADE', result: { ok: true, stdout: '', stderr: '' } },
  ]);
}

/** The rendered ruleset shipped to a converge = the stdin of the iptables-restore ssh call. */
function convergedRuleset(calls: { cmd: string; input?: string }[]): string {
  return calls.find((c) => c.cmd.includes('iptables-restore'))?.input ?? '';
}

describe('firewall converge — host SSH management boundary', () => {
  test('restricts segmented data-plane legs but leaves internal and secure-mgmt open', () => {
    const interfaceTable = [
      '1: lo    inet 127.0.0.1/8 scope global lo',
      '2: eth0  inet 192.168.0.254/24 scope global eth0',
      '3: eth1  inet 10.0.120.1/24 scope global eth1',
      '4: eth4  inet 10.0.10.1/24 scope global eth4',
    ].join('\n');
    const { run, calls } = fwMock(interfaceTable);

    converge(
      run,
      {
        firewallIp: '192.168.0.254',
        natIp: '192.168.0.253',
        declaredZones: [
          { zone: 'internal', subnet: '192.168.0.0/24' },
          { zone: 'secure-mgmt', subnet: '10.0.120.0/24' },
          { zone: 'dmz', subnet: '10.0.10.0/24' },
        ],
        frontedSubnets: ['192.168.0.0/24', '10.0.120.0/24', '10.0.10.0/24'],
        zoneTiers: [{ name: 'dmz', subnet: '10.0.10.0/24' }],
        trustedSubnets: ['192.168.0.0/24', '10.0.120.0/24'],
        controlPlaneSubnet: '192.168.0.0/24',
      },
      [],
      () => {},
    );

    const ruleset = convergedRuleset(calls);
    expect(ruleset).toContain('-A INPUT -i eth4 -p tcp --dport 22 -j DROP');
    expect(ruleset).not.toContain('-A INPUT -i eth0 -p tcp --dport 22 -j DROP');
    expect(ruleset).not.toContain('-A INPUT -i eth1 -p tcp --dport 22 -j DROP');
    expect(ruleset).toContain(':INPUT ACCEPT [0:0]');
  });

  test('retains a learned data-plane restriction while that interface has no carrier', () => {
    const interfaceTable = [
      '1: lo    inet 127.0.0.1/8 scope global lo',
      '2: eth0  inet 192.168.0.254/24 scope global eth0',
      '3: eth1  inet 10.0.120.1/24 scope global eth1',
    ].join('\n');
    const { run, calls } = fwMock(interfaceTable);

    converge(
      run,
      {
        firewallIp: '192.168.0.254',
        natIp: '192.168.0.253',
        declaredZones: [
          { zone: 'internal', subnet: '192.168.0.0/24' },
          { zone: 'secure-mgmt', subnet: '10.0.120.0/24' },
          { zone: 'dmz', subnet: '10.0.10.0/24' },
        ],
        frontedSubnets: ['192.168.0.0/24', '10.0.120.0/24', '10.0.10.0/24'],
        zoneTiers: [{ name: 'dmz', subnet: '10.0.10.0/24' }],
        interfaceZoneMap: 'eth0=internal,eth1=secure-mgmt,eth4=dmz',
      },
      [],
      () => {},
    );

    expect(convergedRuleset(calls)).toContain('-A INPUT -i eth4 -p tcp --dport 22 -j DROP');
  });

  test('a live reclassification replaces a stale learned data-plane restriction', () => {
    const interfaceTable = [
      '1: lo    inet 127.0.0.1/8 scope global lo',
      '2: eth0  inet 192.168.0.254/24 scope global eth0',
      '3: eth4  inet 10.0.120.1/24 scope global eth4',
    ].join('\n');
    const { run, calls } = fwMock(interfaceTable);
    const recorded: string[] = [];

    converge(
      run,
      {
        firewallIp: '192.168.0.254',
        natIp: '192.168.0.253',
        declaredZones: [
          { zone: 'internal', subnet: '192.168.0.0/24' },
          { zone: 'secure-mgmt', subnet: '10.0.120.0/24' },
          { zone: 'dmz', subnet: '10.0.10.0/24' },
        ],
        frontedSubnets: ['192.168.0.0/24', '10.0.120.0/24', '10.0.10.0/24'],
        zoneTiers: [{ name: 'dmz', subnet: '10.0.10.0/24' }],
        interfaceZoneMap: 'eth0=internal,eth4=dmz',
      },
      [],
      () => {},
      { recordInterfaceZoneMap: (mapping) => recorded.push(mapping) },
    );

    expect(convergedRuleset(calls)).not.toContain('-A INPUT -i eth4 -p tcp --dport 22 -j DROP');
    expect(recorded).toEqual(['eth0=internal,eth4=secure-mgmt']);
  });
});

describe('firewall converge — managed address placement', () => {
  test('assigns the NAT IP to its declared zone interface, not the SSH interface', () => {
    const interfaceTable = [
      '1: lo    inet 127.0.0.1/8 scope global lo',
      '2: eth0  inet 192.168.0.35/24 scope global eth0',
      '3: eth2  inet 10.77.20.1/24 scope global eth2',
    ].join('\n');
    const { run, calls } = fwMock(interfaceTable);

    converge(
      run,
      {
        firewallIp: '192.168.0.35',
        natIp: '10.77.20.253',
        upstreamZone: 'upstream',
        declaredZones: [
          { zone: 'upstream', subnet: '192.168.0.0/24' },
          { zone: 'internal', subnet: '10.77.20.0/24' },
        ],
        frontedSubnets: ['10.77.20.0/24'],
        interfaceBaseline: ['eth0', 'eth2'],
        interfaceZoneMap: 'eth0=upstream,eth2=internal',
        controlPlaneSubnet: '10.77.20.0/24',
        trustedSubnets: ['192.168.0.32/32'],
      },
      [],
      () => {},
    );

    expect(calls.some((c) => c.cmd.includes('ip addr add 10.77.20.253/32 dev eth2'))).toBe(true);
    expect(calls.some((c) => c.cmd.includes('ip addr add 10.77.20.253/32 dev eth0'))).toBe(false);
    const reconciler = calls.find((c) => c.cmd.includes('iptables-managed-addresses.sh'))?.input;
    expect(reconciler).toContain('10.77.20.253 eth2');
    expect(reconciler).not.toContain('10.77.20.253 eth0');
  });
});

describe('firewall converge — exposeService (direct external)', () => {
  test('rejects when no external interface exists and no upstream is wired', async () => {
    const { run } = fwMock(ipAddrShowNoExternal);
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store: memStore(),
    });
    await expect(
      fw.exposeService({ internalIp: '10.0.10.10', ports: [80], description: 'test' }),
    ).rejects.toThrow(/has no external interface/);
  });

  test('registers the forward and converges the rendered ruleset via iptables-restore', async () => {
    const { run, calls } = fwMock();
    const store = memStore();
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store,
    });

    const result = await fw.exposeService({
      internalIp: '10.0.10.10',
      ports: [80],
      description: 'test',
    });
    expect(result).toEqual({ externalIp: '203.0.113.5', natIp: '192.168.0.253' });

    // Registered in the store.
    expect(store.list('192.168.0.254')).toEqual([
      {
        internalIp: '10.0.10.10',
        port: 80,
        protocol: 'TCP',
        ingressIp: undefined,
        description: 'test',
        registeredBy: 'caddy',
      },
    ]);

    // Applied via a single atomic iptables-restore; the rendered ruleset (on stdin)
    // carries the external-iface DNAT + the natIp DNAT + the FORWARD.
    const ruleset = convergedRuleset(calls);
    expect(ruleset).toContain(
      '-A PREROUTING -i eth1 -d 203.0.113.5 -p tcp --dport 80 -j DNAT --to-destination 10.0.10.10:80',
    );
    expect(ruleset).toContain(
      '-A PREROUTING -d 192.168.0.253 -p tcp --dport 80 -j DNAT --to-destination 10.0.10.10:80',
    );
    expect(ruleset).toContain('-A FORWARD -d 10.0.10.10 -p tcp --dport 80 -j ACCEPT');
    // natIp assigned to the firewall NIC (ISS-0098).
    expect(calls.some((c) => c.cmd.includes('ip addr add 192.168.0.253/32'))).toBe(true);
    // The apply command is iptables-restore (not per-rule -A).
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(true);
    expect(
      calls.some((c) => c.cmd.includes('-A PREROUTING') && !c.cmd.includes('iptables-restore')),
    ).toBe(false);
  });
});

describe('firewall converge — upstream delegation', () => {
  test('delegates external exposure upstream, registers locally, and converges natIp DNAT', async () => {
    const { run, calls } = fwMock(ipAddrShowNoExternal); // no external iface → upstream path
    // A downstream firewall must know its zones: it renders their egress
    // translation itself, and a converge that permits egress it cannot translate
    // is refused rather than applied.
    const config = { ...baseConfig, zoneTiers: [{ name: 'app', subnet: '10.0.20.0/24' }] };
    const store = memStore();
    const upstreamCalls: unknown[] = [];
    const upstreamFirewall = {
      async exposeService(opts: unknown) {
        upstreamCalls.push(opts);
        return { externalIp: '203.0.113.99', natIp: '192.168.0.253' };
      },
    };
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config,
      store,
      upstreamFirewall,
    });

    const result = await fw.exposeService({
      internalIp: '10.0.20.42',
      ports: [2222],
      description: 'forgejo ssh',
    });
    expect(result).toEqual({ externalIp: '203.0.113.99', natIp: '192.168.0.253' });
    expect(upstreamCalls).toHaveLength(1);

    const ruleset = convergedRuleset(calls);
    // No external iface → only the natIp DNAT (no -i, no interface-scoped DNAT):
    // inbound external exposure is the upstream's job.
    expect(ruleset).toContain('-A PREROUTING -d 192.168.0.253 -p tcp --dport 2222');
    expect(ruleset).not.toContain('-i eth1');
    // Egress translation, however, is NOT the upstream's job — it has no route
    // back to the zone subnets. Scoped to the zone, out the uplink.
    //
    // The uplink is eth0: the internal leg toward the upstream router. This read
    // `eth1` while the fixture claimed a default route on an interface holding
    // no address. A downstream firewall has no external leg by definition, so
    // eth1 was never the right answer for this shape.
    expect(ruleset).toContain('-A POSTROUTING -s 10.0.20.0/24 -o eth0 -j MASQUERADE');
    // `internal` is this fixture's configured upstream transit zone. It remains
    // available for isolation even though it is correctly absent from the set
    // of downstream networks that need translation.
    expect(ruleset).toContain('-A FORWARD -s 10.0.20.0/24 -d 192.168.0.0/24 -j DROP');
    expect(ruleset).not.toContain('-A POSTROUTING -s 192.168.0.0/24 -o eth0 -j MASQUERADE');
  });
});

describe('firewall converge — withdrawConsumer', () => {
  // The removal path (D4/D11): the ruleset is re-rendered WITHOUT the departing
  // consumer's rows, and nothing is deleted here — celilo drops the rows after
  // the hook returns.
  test('re-renders without the departing consumer and keeps everyone else', async () => {
    const store = memStore();
    store.seed('192.168.0.254', [
      {
        internalIp: '10.0.10.10',
        port: 80,
        protocol: 'TCP',
        description: 'a',
        registeredBy: 'caddy',
      },
      {
        internalIp: '10.0.20.42',
        port: 2222,
        protocol: 'TCP',
        description: 'b',
        registeredBy: 'forgejo',
      },
    ]);
    const { run, calls } = fwMock();
    const fw = createFirewallWithDeps({ hooks: {}, run, config: baseConfig, store });

    await fw.withdrawConsumer('caddy');

    const ruleset = convergedRuleset(calls);
    expect(ruleset).toContain('--dport 2222'); // forgejo's forward survives
    expect(ruleset).not.toContain('--dport 80'); // caddy's is gone from the render
    // The registry is untouched: deleting first and reconciling after would leave
    // the registry saying a forward is gone while the box still has it.
    expect(store.list('192.168.0.254')).toHaveLength(2);
  });

  // The refcount case (D3/D5a). Withdrawing one owner of a shared forward must
  // not take the rule away from the owner that is still there.
  test('a forward another consumer also owns is still rendered', async () => {
    const store = memStore();
    store.seed('192.168.0.254', [
      {
        internalIp: '10.0.10.10',
        port: 80,
        protocol: 'TCP',
        description: 'a',
        registeredBy: 'caddy',
      },
      {
        internalIp: '10.0.10.10',
        port: 80,
        protocol: 'TCP',
        description: 'a',
        registeredBy: 'other',
      },
    ]);
    const { run, calls } = fwMock();
    const fw = createFirewallWithDeps({ hooks: {}, run, config: baseConfig, store });

    await fw.withdrawConsumer('caddy');

    expect(convergedRuleset(calls)).toContain('--dport 80');
  });
});

describe('firewall converge — provider lifecycle', () => {
  test('converges declared base policy without requiring a consumer forward', async () => {
    const { run, calls } = fwMock(ipAddrShowNoExternal);
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store: memStore(),
    });

    await fw.converge();

    const ruleset = convergedRuleset(calls);
    expect(ruleset).toContain('-A POSTROUTING -s 10.0.10.0/24 -o eth0 -j MASQUERADE');
    expect(ruleset).toContain('-A POSTROUTING -s 10.0.20.0/24 -o eth0 -j MASQUERADE');
    expect(ruleset).not.toContain('DNAT');
  });
});

describe('firewall converge — listExposedServices + dry run', () => {
  test('listExposedServices reads from the store (not the box)', async () => {
    const store = memStore();
    store.seed('192.168.0.254', [
      {
        internalIp: '10.0.20.5',
        port: 443,
        protocol: 'TCP',
        description: 'caddy',
        registeredBy: 'caddy',
      },
    ]);
    const { run } = fwMock();
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store,
    });
    const services = await fw.listExposedServices();
    expect(services).toHaveLength(1);
    expect(services[0]).toMatchObject({
      externalPort: 443,
      internalIp: '10.0.20.5',
      protocol: 'TCP',
    });
  });

  test('dry run renders but never applies iptables-restore', () => {
    const { run, calls } = fwMock();
    const logs: string[] = [];
    converge(
      run,
      { ...baseConfig, dryRun: true },
      [
        {
          internalIp: '10.0.10.10',
          port: 80,
          protocol: 'TCP',
          description: 'x',
          registeredBy: 'caddy',
        },
      ],
      (m) => logs.push(m),
    );
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('ip addr add'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('iptables-managed-addresses.sh'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('celilo-iptables-addresses.service'))).toBe(false);
    expect(logs.some((l) => l.includes('[DRY RUN]'))).toBe(true);
  });
});

// openspec/changes/firewall-converge-safety: the converge no longer applies
// unconditionally. It renders, checks the render for the properties the fleet
// depends on, diffs against what the box already holds, and refuses what it
// cannot account for.
describe('firewall converge — safety interlock', () => {
  const downstream = {
    ...baseConfig,
    zoneTiers: [{ name: 'app', subnet: '10.0.20.0/24' }],
    trustedSubnets: ['10.0.120.0/24'],
    controlPlaneSubnet: '10.0.120.0/24',
  };
  const forwards: PortForward[] = [
    {
      internalIp: '10.0.20.5',
      port: 443,
      protocol: 'TCP',
      description: 'caddy',
      registeredBy: 'caddy',
    },
  ];

  /** Converge against a box holding `box`, collecting the log. */
  function convergeAgainst(box: BoxRulesets, config: FirewallConfig = downstream) {
    const { run, calls } = fwMock(ipAddrShowNoExternal, box);
    const logs: string[] = [];
    return {
      calls,
      logs,
      go: () => converge(run, config, forwards, (m) => logs.push(m)),
    };
  }

  /** The set the converge is about to render, as the previous render would hold it. */
  function renderedBaseline(): string {
    const { calls, go } = convergeAgainst({});
    go();
    return convergedRuleset(calls);
  }

  test('an unattributable removal blocks the apply and names the rule', () => {
    // A rule that is persisted on the box but that celilo never rendered — the
    // incident's hand-added SNAT. Nothing in the registry explains removing it.
    const handAdded = '-A POSTROUTING -o eth1 -j MASQUERADE';
    const baseline = renderedBaseline();
    const { logs, calls, go } = convergeAgainst({
      persisted: `${baseline}\n*nat\n${handAdded}\nCOMMIT\n`,
      previous: baseline,
    });
    expect(go).toThrow(/REFUSED/);
    expect(() => go()).toThrow(handAdded);
    // and the working ruleset is left in place
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(false);
    expect(logs.join('\n')).not.toContain('Converged');
  });

  test('an attributable removal proceeds — the registry change explains it', () => {
    // celilo rendered a DNS forward last time and no longer does: present in the
    // previous render, so its removal follows from the registry.
    const baseline = renderedBaseline();
    const dropped =
      '-A PREROUTING -d 192.168.0.253 -p udp --dport 53 -j DNAT --to-destination 10.0.20.9:53';
    const withDropped = `${baseline}\n*nat\n${dropped}\nCOMMIT\n`;
    const { logs, calls, go } = convergeAgainst({
      persisted: withDropped,
      previous: withDropped,
    });
    go();
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(true);
    expect(logs.join('\n')).toContain('Removed 1 rule(s) celilo previously rendered');
  });

  test('force applies anyway, and records what it removed', () => {
    const handAdded = '-A POSTROUTING -o eth1 -j MASQUERADE';
    const baseline = renderedBaseline();
    const { logs, calls, go } = convergeAgainst(
      { persisted: `${baseline}\n*nat\n${handAdded}\nCOMMIT\n`, previous: baseline },
      { ...downstream, force: true },
    );
    go();
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(true);
    expect(logs.join('\n')).toContain(handAdded);
  });

  test('bootstrap: no retained previous render adopts the current set cleanly', () => {
    // The first converge after this change lands has nothing to attribute
    // against. Refusing there would be the right instinct and the wrong
    // ergonomics — it applies, and the apply retains the baseline.
    const { logs, calls, go } = convergeAgainst({
      persisted: '*nat\n-A POSTROUTING -o eth1 -j MASQUERADE\nCOMMIT\n',
      previous: null,
    });
    go();
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(true);
    expect(logs.join('\n')).toContain('adopting the current');
  });

  test('a render that would strand the control plane refuses, naming the zones', () => {
    const { logs, calls, go } = convergeAgainst(
      {},
      { ...downstream, trustedSubnets: ['192.168.0.0/24'] }, // celilo-mgr is not here
    );
    expect(go).toThrow(/control-plane-unreachable/);
    expect(() => go()).toThrow('10.0.20.0/24');
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(false);
    expect(logs.join('\n')).not.toContain('Converged');
  });

  test('a converge that applied with findings reports them, not silent green', () => {
    const { logs, go } = convergeAgainst({}, { ...downstream, controlPlaneSubnet: undefined });
    go();
    expect(logs.join('\n')).toContain('control-plane-unknown');
  });

  test('live-vs-persisted drift is reported and NEVER blocks', () => {
    const baseline = renderedBaseline();
    const { logs, calls, go } = convergeAgainst({
      persisted: baseline,
      previous: baseline,
      live: `${baseline}\n*nat\n-A POSTROUTING -o eth1 -j MASQUERADE\nCOMMIT\n`,
    });
    go();
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(true);
    expect(logs.join('\n')).toContain('would not survive');
  });

  test('dry run reports the findings, not just the rules the operator must read', () => {
    const { logs, calls, go } = convergeAgainst(
      {},
      { ...downstream, dryRun: true, trustedSubnets: ['192.168.0.0/24'] },
    );
    go();
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(false);
    expect(logs.join('\n')).toContain('[DRY RUN]');
    expect(logs.join('\n')).toContain('control-plane-unreachable');
  });
});

describe('ensureEgressNat', () => {
  test('adds MASQUERADE on the external interface (additive, persisted)', () => {
    const { run, calls } = fwMock();
    ensureEgressNat(run, '192.168.0.254', () => {});
    const masq = calls.find((c) => c.cmd.includes('MASQUERADE'));
    expect(masq?.cmd).toContain('-o eth1');
    expect(masq?.cmd).toContain('iptables-save');
  });

  test('no external interface → no-op (upstream handles egress)', () => {
    const { run, calls } = fwMock(ipAddrShowNoExternal);
    ensureEgressNat(run, '192.168.0.254', () => {});
    expect(calls.some((c) => c.cmd.includes('MASQUERADE'))).toBe(false);
  });
});

/**
 * §8 at the converge level — the SIDE EFFECTS, not just the decision.
 *
 * `interface-checks.test.ts` covers what celilo decides. These cover what it
 * actually does to the box, which is where the damage would be: a link brought
 * down at the wrong moment, or a baseline recorded for a box nobody signed off.
 */
describe('§8 — onboarding applies nothing; a baselined box isolates what appeared', () => {
  /** A firewall with one interface (`wg0`) that no declaration accounts for. */
  const withAlien = [
    '1: lo    inet 127.0.0.1/8 scope global lo',
    '2: eth0  inet 192.168.0.254/24 scope global eth0', // internal — carries the default route
    '3: eth1  inet 10.0.10.1/24 scope global eth1', // dmz — a zone BEHIND the firewall
    '4: wg0   inet 10.255.255.1/24 scope global wg0', // declared by nothing
  ].join('\n');

  // `frontedSubnets` mirrors `declaredZones`, exactly as `loadFirewallZones`
  // derives one from the other. Supplying zones without subnets would make the
  // egress-translation check refuse for an unrelated reason.
  // A real downstream firewall: an internal leg carrying the default route and a
  // dmz behind it. `frontedSubnets` mirrors `declaredZones`, as
  // `loadFirewallZones` derives one from the other — zones without the matching
  // subnets make the egress-translation check refuse for an unrelated reason.
  const declaredInternalOnly = {
    ...baseConfig,
    declaredZones: [
      { zone: 'internal', subnet: '192.168.0.0/24' },
      { zone: 'dmz', subnet: '10.0.10.0/24' },
    ],
    frontedSubnets: ['192.168.0.0/24', '10.0.10.0/24'],
  };

  test('§8.10 — onboarding applies NOTHING: no ruleset, no link change, no baseline', () => {
    const { run, calls } = fwMock(withAlien);
    const recorded: string[][] = [];

    expect(() =>
      converge(run, { ...declaredInternalOnly, declaredZones: [] }, [], () => {}, {
        recordBaseline: (names) => recorded.push(names),
      }),
    ).toThrow(/unaccounted-interfaces/);

    // The whole onboarding contract, as three assertions about the wire.
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('ip link set'))).toBe(false);
    expect(recorded).toEqual([]);
  });

  test('§8.5 — a clean converge records the baseline exactly once', () => {
    const { run } = fwMock();
    const recorded: string[][] = [];

    converge(run, baseConfig, [], () => {}, { recordBaseline: (n) => recorded.push(n) });
    expect(recorded).toEqual([['eth0', 'eth1']]);

    // With a baseline already present it is not re-recorded — the box was signed
    // off once, and re-recording would silently adopt whatever is there now.
    const second: string[][] = [];
    converge(run, { ...baseConfig, interfaceBaseline: ['eth0', 'eth1'] }, [], () => {}, {
      recordBaseline: (n) => second.push(n),
    });
    expect(second).toEqual([]);
  });

  test('§8.6/8.7 — a post-baseline alien leg is DROPped in the ruleset, then brought down', () => {
    const { run, calls } = fwMock(withAlien);
    const events: Array<{ iface: string }> = [];

    converge(run, { ...declaredInternalOnly, interfaceBaseline: ['eth0', 'eth1'] }, [], () => {}, {
      emitInterfaceDisabled: (e) => events.push({ iface: e.iface }),
    });

    const ruleset = convergedRuleset(calls);
    expect(ruleset).toContain('-A INPUT -i wg0 -j DROP');
    expect(ruleset).toContain('-A FORWARD -i wg0 -j DROP');
    expect(ruleset).toContain('-A FORWARD -o wg0 -j DROP');
    // The INPUT chain policy is untouched — per-interface, not wholesale (D6).
    expect(ruleset).toContain(':INPUT ACCEPT [0:0]');

    // §8.8 — the action is announced, so an unattended converge is visible.
    expect(events).toEqual([{ iface: 'wg0' }]);
  });

  test('§8.7 — ORDER: the ruleset is applied BEFORE the link goes down', () => {
    // Reversing these opens a window with neither protection nor connectivity,
    // and leaves a link down after a ruleset that rolled back.
    const { run, calls } = fwMock(withAlien);
    converge(run, { ...declaredInternalOnly, interfaceBaseline: ['eth0', 'eth1'] }, [], () => {});

    const applyAt = calls.findIndex((c) => c.cmd.includes('iptables-restore <'));
    const linkAt = calls.findIndex((c) => c.cmd.includes('ip link set wg0 down'));
    expect(applyAt).toBeGreaterThanOrEqual(0);
    expect(linkAt).toBeGreaterThanOrEqual(0);
    expect(applyAt).toBeLessThan(linkAt);
  });

  test('§8.11 — a FAILED apply brings no link down', () => {
    const { run, calls } = createMockRunner([
      { match: '#CELILO-SECTION', result: { ok: true, stdout: snapshotStdout({}), stderr: '' } },
      {
        match: 'ip -o addr show scope global',
        result: { ok: true, stdout: withAlien, stderr: '' },
      },
      {
        match: 'ip -o addr show to',
        result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' },
      },
      { match: 'ip addr add', result: { ok: true, stdout: '', stderr: '' } },
      {
        match: 'ip route show default',
        result: { ok: true, stdout: 'default via 192.168.0.1 dev eth0', stderr: '' },
      },
      // The apply fails — validation rejected the set, or the box rolled back.
      { match: 'iptables-restore', result: { ok: false, stdout: '', stderr: 'bad ruleset' } },
      { match: 'MASQUERADE', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    expect(() =>
      converge(run, { ...declaredInternalOnly, interfaceBaseline: ['eth0', 'eth1'] }, [], () => {}),
    ).toThrow(/converge failed/);

    expect(calls.some((c) => c.cmd.includes('ip link set'))).toBe(false);
  });

  test('§8.13 — the default-route interface is never disabled', () => {
    // D11 puts it in `internal` or `external` by definition, so it cannot
    // classify alien. This asserts the invariant end to end rather than trusting
    // the classifier in isolation.
    const { run, calls } = fwMock(withAlien);
    converge(run, { ...declaredInternalOnly, interfaceBaseline: ['eth0', 'eth1'] }, [], () => {});

    expect(calls.some((c) => c.cmd.includes('ip link set eth0 down'))).toBe(false);
    expect(convergedRuleset(calls)).not.toContain('-A INPUT -i eth0 -j DROP');
  });
});
