import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { MockRunnerResponse } from '@celilo/capabilities';
import { createFirewallWithDeps, ensureEgressNat } from './firewall-functions';

const baseConfig = {
  firewallIp: '192.168.0.254',
  natIp: '192.168.0.253',
};

const ipAddrShowExternal = [
  '1: lo    inet 127.0.0.1/8 scope global lo',
  '2: eth0  inet 192.168.0.254/24 scope global eth0',
  '3: eth1  inet 203.0.113.5/24 scope global eth1',
].join('\n');

const ipAddrShowNoExternal = ['1: lo inet 127.0.0.1/8 scope global lo'].join('\n');

describe('createFirewallWithDeps — direct external access', () => {
  test('rejects when no external interface exists and no upstream is wired', async () => {
    const { run } = createMockRunner([
      { match: 'ip -o addr show scope global', result: { ok: true, stdout: ipAddrShowNoExternal, stderr: '' } },
    ]);

    const fw = createFirewallWithDeps({ run, config: baseConfig });

    await expect(
      fw.exposeService({
        internalIp: '10.0.10.10',
        ports: [80],
        description: 'test',
      }),
    ).rejects.toThrow(/has no external interface/);
  });

  test('issues DNAT and FORWARD adds when check returns non-zero', async () => {
    const responses: MockRunnerResponse[] = [
      { match: 'ip -o addr show scope global', result: { ok: true, stdout: ipAddrShowExternal, stderr: '' } },
      // ISS-0098: ensureNatIpAssigned looks up the firewall's interface and adds natIp.
      { match: 'ip -o addr show to', result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' } },
      { match: 'ip addr add', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-C PREROUTING', result: { ok: false, stdout: '', stderr: 'no such rule' } },
      { match: '-A PREROUTING', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-C FORWARD', result: { ok: false, stdout: '', stderr: 'no such rule' } },
      { match: '-A FORWARD', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: '', stderr: '' } },
    ];
    const { run, calls } = createMockRunner(responses);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    const result = await fw.exposeService({
      internalIp: '10.0.10.10',
      ports: [80],
      description: 'test',
    });

    expect(result).toEqual({ externalIp: '203.0.113.5', natIp: '192.168.0.253' });

    // External-IP DNAT (restricted to the external interface).
    const addDnat = calls.find((c) => c.cmd.includes('-A PREROUTING') && c.cmd.includes('-d 203.0.113.5'));
    expect(addDnat?.cmd).toContain('-i eth1');
    expect(addDnat?.cmd).toContain('--dport 80');
    expect(addDnat?.cmd).toContain('--to-destination 10.0.10.10:80');

    // ISS-0098: natIp DNAT — no `-i` interface restriction (reachable from any
    // zone), and the natIp was assigned to the firewall's interface.
    const natDnat = calls.find((c) => c.cmd.includes('-A PREROUTING') && c.cmd.includes('-d 192.168.0.253'));
    expect(natDnat?.cmd).toContain('--to-destination 10.0.10.10:80');
    expect(natDnat?.cmd).not.toContain('-i eth1');
    expect(calls.some((c) => c.cmd.includes('ip addr add 192.168.0.253/32'))).toBe(true);
  });

  test('ingressIp: dedicated internal-only ingress — assigns the IP, DNATs it, NO public exposure (ISS-0156)', async () => {
    const responses: MockRunnerResponse[] = [
      // ensureIpAssigned: look up the firewall iface, then add the ingress IP.
      { match: 'ip -o addr show to', result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' } },
      { match: 'ip addr add', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-C PREROUTING', result: { ok: false, stdout: '', stderr: 'no such rule' } },
      { match: '-A PREROUTING', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-C FORWARD', result: { ok: false, stdout: '', stderr: 'no such rule' } },
      { match: '-A FORWARD', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: '', stderr: '' } },
    ];
    const { run, calls } = createMockRunner(responses);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    const result = await fw.exposeService({
      internalIp: '10.0.10.53', // resolver's dmz IP
      ports: [53],
      protocol: 'UDP',
      description: 'dns-internal ingress',
      ingressIp: '192.168.0.252', // dedicated DNS-ingress IP (IPAM-allocated on internal)
    });

    // Reports the ingress IP as the single reachable address.
    expect(result).toEqual({ externalIp: '192.168.0.252', natIp: '192.168.0.252' });

    // The dedicated ingress IP is assigned to the firewall interface.
    expect(calls.some((c) => c.cmd.includes('ip addr add 192.168.0.252/32'))).toBe(true);

    // DNAT targets the ingress IP, no `-i` restriction (any zone), → resolver:53.
    const dnat = calls.find((c) => c.cmd.includes('-A PREROUTING') && c.cmd.includes('-d 192.168.0.252'));
    expect(dnat?.cmd).toContain('--dport 53');
    expect(dnat?.cmd).toContain('--to-destination 10.0.10.53:53');
    expect(dnat?.cmd).not.toContain('-i ');

    // NO public exposure: never detects/uses an external interface, never DNATs
    // an external IP, and never touches the shared natIp.
    expect(calls.some((c) => c.cmd.includes('ip -o addr show scope global'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('-d 203.0.113.5'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('192.168.0.253'))).toBe(false);
  });

  test('skips DNAT add when rule already exists', async () => {
    const responses: MockRunnerResponse[] = [
      { match: 'ip -o addr show scope global', result: { ok: true, stdout: ipAddrShowExternal, stderr: '' } },
      { match: 'ip -o addr show to', result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' } },
      { match: 'ip addr add', result: { ok: false, stdout: '', stderr: 'exists' } },
      { match: '-C PREROUTING', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-C FORWARD', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: '', stderr: '' } },
    ];
    const { run, calls } = createMockRunner(responses);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    await fw.exposeService({
      internalIp: '10.0.10.10',
      ports: [80],
      description: 'test',
    });

    expect(calls.some((c) => c.cmd.includes('-A PREROUTING'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('-A FORWARD'))).toBe(false);
  });

  test('expands port ranges into individual rules', async () => {
    const responses: MockRunnerResponse[] = [
      { match: 'ip -o addr show scope global', result: { ok: true, stdout: ipAddrShowExternal, stderr: '' } },
      { match: 'ip -o addr show to', result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' } },
      { match: 'ip addr add', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-C PREROUTING', result: { ok: false, stdout: '', stderr: 'n' } },
      { match: '-A PREROUTING', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-C FORWARD', result: { ok: false, stdout: '', stderr: 'n' } },
      { match: '-A FORWARD', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: '', stderr: '' } },
    ];
    const { run, calls } = createMockRunner(responses);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    await fw.exposeService({
      internalIp: '10.0.10.10',
      ports: [{ start: 10, end: 12 }],
      description: 'range test',
    });

    // Each port now emits TWO PREROUTING adds: the external-IP DNAT and the
    // ISS-0098 natIp DNAT. Assert both families cover all three ports.
    const extAdds = calls.filter((c) => c.cmd.includes('-A PREROUTING') && c.cmd.includes('-d 203.0.113.5'));
    const natAdds = calls.filter((c) => c.cmd.includes('-A PREROUTING') && c.cmd.includes('-d 192.168.0.253'));
    expect(extAdds).toHaveLength(3);
    expect(natAdds).toHaveLength(3);
    expect(extAdds.map((c) => c.cmd.match(/--dport (\d+)/)![1]).sort()).toEqual(['10', '11', '12']);
    expect(natAdds.map((c) => c.cmd.match(/--dport (\d+)/)![1]).sort()).toEqual(['10', '11', '12']);
  });

  // Defect 3 (work-actually-happened invariant). Calling exposeService
  // with an empty ports array — or, more subtly, with a ports array
  // that flattenPorts reduces to empty — used to be a no-op masquerading
  // as success. exposeService now throws on either condition.

  test('rejects empty ports array — empty input is a caller bug', async () => {
    const { run } = createMockRunner([]);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    await expect(
      fw.exposeService({
        internalIp: '10.0.10.10',
        ports: [],
        description: 'test',
      }),
    ).rejects.toThrow(/exposeService called with empty ports/);
  });

  test('propagates flattenPorts validation errors', async () => {
    // Without flattenPorts' Defect-2 validation, a stringly-typed port
    // would silently return [] and exposeService would log success
    // without adding rules. Now it throws at flattenPorts; that error
    // propagates out of exposeService.
    const { run } = createMockRunner([]);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    await expect(
      fw.exposeService({
        internalIp: '10.0.10.10',
        // biome-ignore lint/suspicious/noExplicitAny: testing runtime type mismatch
        ports: ['2222' as any],
        description: 'test',
      }),
    ).rejects.toThrow(/Invalid port spec/);
  });
});

describe('createFirewallWithDeps — upstream delegation', () => {
  test('delegates to upstream, uses upstream externalIp, and writes local DNAT on NAT IP', async () => {
    const responses: MockRunnerResponse[] = [
      // interface lookup + addr add (ignored failure pattern)
      { match: 'ip -o addr show to', result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' } },
      { match: 'ip addr add', result: { ok: false, stdout: '', stderr: 'exists' } },
      // DNAT/FORWARD add path
      { match: '-C PREROUTING', result: { ok: false, stdout: '', stderr: 'n' } },
      { match: '-A PREROUTING', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-C FORWARD', result: { ok: false, stdout: '', stderr: 'n' } },
      { match: '-A FORWARD', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: '', stderr: '' } },
    ];
    const { run, calls } = createMockRunner(responses);

    const upstreamCalls: unknown[] = [];
    const upstream = {
      async exposeService(opts: unknown) {
        upstreamCalls.push(opts);
        return { externalIp: '203.0.113.99', natIp: 'unused' };
      },
    };

    const fw = createFirewallWithDeps({ run, config: baseConfig, upstreamFirewall: upstream });
    const result = await fw.exposeService({
      internalIp: '10.0.10.10',
      ports: [443],
      description: 'delegated',
    });

    expect(result).toEqual({ externalIp: '203.0.113.99', natIp: '192.168.0.253' });

    // Upstream was asked to expose OUR NAT IP, not the raw internal IP.
    expect(upstreamCalls).toHaveLength(1);
    const up = upstreamCalls[0] as { internalIp: string; ports: unknown[] };
    expect(up.internalIp).toBe('192.168.0.253');

    // Local DNAT should target the NAT IP (not the external IP).
    const localDnat = calls.find((c) => c.cmd.includes('-A PREROUTING'));
    expect(localDnat?.cmd).toContain('-d 192.168.0.253');
    expect(localDnat?.cmd).toContain('--to-destination 10.0.10.10:443');
  });

  test('dry run skips -A rules and persistence', async () => {
    const responses: MockRunnerResponse[] = [
      { match: 'ip -o addr show to', result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' } },
      { match: 'ip addr add', result: { ok: true, stdout: '', stderr: '' } },
    ];
    const { run, calls } = createMockRunner(responses);
    const upstream = {
      async exposeService() {
        return { externalIp: '203.0.113.99', natIp: 'unused' };
      },
    };
    const fw = createFirewallWithDeps({
      run,
      config: { ...baseConfig, dryRun: true },
      upstreamFirewall: upstream,
    });

    await fw.exposeService({
      internalIp: '10.0.10.10',
      ports: [80],
      description: 'test',
    });

    expect(calls.some((c) => c.cmd.includes('-A PREROUTING'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('iptables-save'))).toBe(false);
  });
});

describe('createFirewallWithDeps.listExposedServices', () => {
  test('parses iptables -t nat -L output into exposed-service records', async () => {
    const natOut = [
      'Chain PREROUTING (policy ACCEPT)',
      '1    DNAT       tcp  --  0.0.0.0/0  192.168.0.253  tcp dpt:80  to:10.0.10.10:80',
      '2    DNAT       tcp  --  0.0.0.0/0  192.168.0.253  tcp dpt:443 to:10.0.10.10:443',
    ].join('\n');
    const { run } = createMockRunner([
      { match: 'iptables -t nat -L PREROUTING', result: { ok: true, stdout: natOut, stderr: '' } },
    ]);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    const services = await fw.listExposedServices();
    expect(services).toHaveLength(2);
    expect(services[0].externalPort).toBe(80);
    expect(services[1].externalPort).toBe(443);
  });
});

describe('createFirewallWithDeps.unexposeService', () => {
  test('issues -D for both DNAT and FORWARD (upstream-delegation shape)', async () => {
    const { run, calls } = createMockRunner([
      // detectExternalInterface — return no external iface so we only
      // try the upstream-delegation shape.
      { match: 'ip -o addr show scope global', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-D PREROUTING', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-D FORWARD', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    await fw.unexposeService({ internalIp: '10.0.10.10', ports: [443] });

    const delPre = calls.find((c) => c.cmd.includes('-D PREROUTING'));
    expect(delPre?.cmd).toContain('--dport 443');
    const delFw = calls.find((c) => c.cmd.includes('-D FORWARD'));
    expect(delFw?.cmd).toContain('--dport 443');
  });

  test('also tries the direct-external rule shape when an external iface is detected', async () => {
    // Reproduces the bug fixed by E2E_TEST_UPDATES.md T1c forensics:
    // exposeService in direct-external mode installs DNAT keyed on
    // (externalIface, externalIp), but the old unexposeService only
    // tried the upstream-delegation shape (keyed on natIp). Result:
    // the direct-external rule was orphaned forever after every
    // uninstall.
    const { run, calls } = createMockRunner([
      {
        match: 'ip -o addr show scope global',
        result: {
          ok: true,
          stdout: '3: eth3    inet 100.100.0.100/24 brd 100.100.0.255 scope global eth3',
          stderr: '',
        },
      },
      { match: '-D PREROUTING', result: { ok: true, stdout: '', stderr: '' } },
      { match: '-D FORWARD', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    const fw = createFirewallWithDeps({ run, config: baseConfig });

    await fw.unexposeService({ internalIp: '10.0.10.10', ports: [443] });

    // Two PREROUTING deletes: one direct-external shape, one upstream.
    const preDeletes = calls.filter((c) => c.cmd.includes('-D PREROUTING'));
    expect(preDeletes.length).toBe(2);
    // Direct-external rule references the iface and external IP.
    const directDelete = preDeletes.find(
      (c) => c.cmd.includes('-i eth3') && c.cmd.includes('-d 100.100.0.100'),
    );
    expect(directDelete).toBeDefined();
    expect(directDelete?.cmd).toContain('--dport 443');
    // Upstream-delegation rule references natIp.
    const upstreamDelete = preDeletes.find(
      (c) => !c.cmd.includes('-i eth3') && c.cmd.includes(`-d ${baseConfig.natIp}`),
    );
    expect(upstreamDelete).toBeDefined();
    expect(upstreamDelete?.cmd).toContain('--dport 443');
  });
});

describe('ensureEgressNat (ISS-0156)', () => {
  const ipAddrExternal = [
    '1: lo    inet 127.0.0.1/8 scope global lo',
    '2: eth0  inet 192.168.0.254/24 scope global eth0',
    '3: eth1  inet 203.0.113.5/24 scope global eth1',
  ].join('\n');
  const ipAddrNoExternal = [
    '1: lo   inet 127.0.0.1/8 scope global lo',
    '2: eth0 inet 192.168.0.254/24 scope global eth0',
  ].join('\n');

  test('MASQUERADEs on the external interface only (not blanket)', () => {
    const { run, calls } = createMockRunner([
      { match: 'ip -o addr show scope global', result: { ok: true, stdout: ipAddrExternal, stderr: '' } },
      { match: '-C POSTROUTING', result: { ok: false, stdout: '', stderr: 'no rule' } },
      { match: '-A POSTROUTING', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    ensureEgressNat(run, '192.168.0.254', () => {});
    const masq = calls.find((c) => c.cmd.includes('-A POSTROUTING') && c.cmd.includes('MASQUERADE'));
    expect(masq?.cmd).toContain('-o eth1'); // scoped to the external interface
    expect(masq?.cmd).toContain('-t nat');
  });

  test('no-op when there is no external interface (upstream-delegation topology)', () => {
    const { run, calls } = createMockRunner([
      { match: 'ip -o addr show scope global', result: { ok: true, stdout: ipAddrNoExternal, stderr: '' } },
    ]);
    ensureEgressNat(run, '192.168.0.254', () => {});
    expect(calls.some((c) => c.cmd.includes('MASQUERADE'))).toBe(false);
  });
});
