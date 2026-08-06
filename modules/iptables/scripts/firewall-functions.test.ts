import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { PortForward, PortForwardStore } from '@celilo/capabilities';
import {
  type FirewallConfig,
  converge,
  createFirewallWithDeps,
  ensureEgressNat,
} from './firewall-functions';

const baseConfig = { firewallIp: '192.168.0.254', natIp: '192.168.0.253' };

const ipAddrShowExternal = [
  '1: lo    inet 127.0.0.1/8 scope global lo',
  '2: eth0  inet 192.168.0.254/24 scope global eth0',
  '3: eth1  inet 203.0.113.5/24 scope global eth1',
].join('\n');
const ipAddrShowNoExternal = '1: lo inet 127.0.0.1/8 scope global lo';

/** In-memory PortForwardStore for tests. */
function memStore(): PortForwardStore {
  const rows = new Map<string, PortForward[]>();
  const key = (f: { internalIp: string; port: number; protocol: string; ingressIp?: string }) =>
    `${f.internalIp}|${f.port}|${f.protocol}|${f.ingressIp ?? ''}`;
  return {
    list: (fw) => rows.get(fw) ?? [],
    add: (fw, f) => {
      const arr = (rows.get(fw) ?? []).filter((x) => key(x) !== key(f));
      arr.push(f);
      rows.set(fw, arr);
    },
    remove: (fw, internalIp, port, protocol, ingressIp) => {
      const k = key({ internalIp, port, protocol, ingressIp });
      rows.set(
        fw,
        (rows.get(fw) ?? []).filter((x) => key(x) !== k),
      );
    },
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
      match: 'ip route show default',
      result: { ok: true, stdout: 'default via 203.0.113.1 dev eth1', stderr: '' },
    },
    { match: 'iptables-restore', result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    // ensureEgressNat's additive MASQUERADE + iptables-save command.
    { match: 'MASQUERADE', result: { ok: true, stdout: '', stderr: '' } },
  ]);
}

/** The rendered ruleset shipped to a converge = the stdin of the iptables-restore ssh call. */
function convergedRuleset(calls: { cmd: string; input?: string }[]): string {
  return calls.find((c) => c.cmd.includes('iptables-restore'))?.input ?? '';
}

describe('firewall converge — exposeService (direct external)', () => {
  test('rejects when no external interface exists and no upstream is wired', async () => {
    const { run } = fwMock(ipAddrShowNoExternal);
    const fw = createFirewallWithDeps({ run, config: baseConfig, store: memStore() });
    await expect(
      fw.exposeService({ internalIp: '10.0.10.10', ports: [80], description: 'test' }),
    ).rejects.toThrow(/has no external interface/);
  });

  test('registers the forward and converges the rendered ruleset via iptables-restore', async () => {
    const { run, calls } = fwMock();
    const store = memStore();
    const fw = createFirewallWithDeps({ run, config: baseConfig, store });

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
    const fw = createFirewallWithDeps({ run, config, store, upstreamFirewall });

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
    expect(ruleset).toContain('-A POSTROUTING -s 10.0.20.0/24 -o eth1 -j MASQUERADE');
  });
});

describe('firewall converge — unexposeService', () => {
  test('removes the forward from the store and re-converges without it', async () => {
    const store = memStore();
    store.add('192.168.0.254', {
      internalIp: '10.0.10.10',
      port: 80,
      protocol: 'TCP',
      description: 'a',
    });
    store.add('192.168.0.254', {
      internalIp: '10.0.10.10',
      port: 443,
      protocol: 'TCP',
      description: 'b',
    });
    const { run, calls } = fwMock();
    const fw = createFirewallWithDeps({ run, config: baseConfig, store });

    await fw.unexposeService({ internalIp: '10.0.10.10', ports: [80] });

    expect(store.list('192.168.0.254').map((f) => f.port)).toEqual([443]);
    const ruleset = convergedRuleset(calls);
    expect(ruleset).toContain('--dport 443'); // 443 survives
    expect(ruleset).not.toContain('--dport 80'); // 80 gone from the rendered set
  });
});

describe('firewall converge — listExposedServices + dry run', () => {
  test('listExposedServices reads from the store (not the box)', async () => {
    const store = memStore();
    store.add('192.168.0.254', {
      internalIp: '10.0.20.5',
      port: 443,
      protocol: 'TCP',
      description: 'caddy',
    });
    const { run } = fwMock();
    const fw = createFirewallWithDeps({ run, config: baseConfig, store });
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
      [{ internalIp: '10.0.10.10', port: 80, protocol: 'TCP', description: 'x' }],
      (m) => logs.push(m),
    );
    expect(calls.some((c) => c.cmd.includes('iptables-restore'))).toBe(false);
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
    { internalIp: '10.0.20.5', port: 443, protocol: 'TCP', description: 'caddy' },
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
