/**
 * §4 — the remaining rungs.
 *
 * The theme running through these tests is **not raising false alarms**. A
 * laptop has several idle interfaces, gateways routinely drop ICMP and hold no
 * open ports, and half the useful posture data needs root. Every one of those
 * is normal, and a tool that faults them is one an operator stops reading.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Deadline } from '../exec';
import type { Finding } from '../findings';
import {
  type InterfaceState,
  type Route,
  isSelfAssigned,
  parseArp,
  parseFirewallState,
  parseIfconfig,
} from '../parsers';
import type { SystemState } from '../state';
import { type FakeResponse, fakeRunner } from '../test-support';
import { appRung, postureRung } from './app';
import { addressFindings, linkFindings } from './local';
import { captiveRung, gatewayRung, transitRung } from './path';

const FIXTURES = join(import.meta.dir, '..', '..', 'test-fixtures');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf-8');
const byCheck = (f: Finding[], check: string) => f.find((x) => x.key.endsWith(`/check:${check}`));

const ROUTES: Route[] = [
  { destination: 'default', gateway: '192.0.2.1', flags: 'UGScg', netif: 'en0' },
];

function stateWith(over: Partial<SystemState>): SystemState {
  return {
    connections: [],
    dns: { resolvers: [], scoped: [] },
    routes: ROUTES,
    services: [],
    configuredDns: new Map(),
    dhcp: new Map(),
    wg: [],
    wgAccess: 'ok',
    wgNames: new Map(),
    wgQuickTunnels: [],
    wgConfigured: [],
    etcResolver: [],
    helperStatus: 'absent',
    wgHelperSkipped: false,
    interfaces: new Map(),
    ...over,
  };
}

const deps = (table: Record<string, FakeResponse>) => ({
  run: fakeRunner(table),
  deadline: Deadline.in(10_000),
});

describe('parsers', () => {
  test('ifconfig: an active interface', () => {
    const iface = parseIfconfig(fixture('ifconfig-en0.txt'));
    expect(iface).toMatchObject({ name: 'en0', active: true, up: true, mtu: 1500 });
    expect(iface?.addresses).toEqual(['192.0.2.105']);
    expect(iface?.macAddress).toBe('02:00:00:00:00:aa');
  });

  test('ifconfig: an inactive interface is inactive even though its FLAGS say UP', () => {
    // The flags word says UP,RUNNING on an interface with no carrier. Reading
    // the flags instead of `status:` reports a dead link as healthy.
    const iface = parseIfconfig(fixture('ifconfig-en0-down.txt'));
    expect(iface?.up).toBe(true);
    expect(iface?.active).toBe(false);
    expect(iface?.addresses).toEqual([]);
  });

  test('ifconfig: a self-assigned address is detected', () => {
    const iface = parseIfconfig(fixture('ifconfig-en0-selfassigned.txt'));
    expect(iface?.addresses).toEqual(['169.254.113.7']);
    expect(iface?.addresses.every(isSelfAssigned)).toBe(true);
    expect(isSelfAssigned('192.0.2.105')).toBe(false);
  });

  test('arp: resolved vs incomplete', () => {
    expect(parseArp(fixture('arp-gateway.txt'))).toBe('2:0:0:0:0:1');
    expect(parseArp(fixture('arp-incomplete.txt'))).toBeNull();
  });

  test('firewall state: enabled, disabled, and unreadable are three answers', () => {
    expect(parseFirewallState(fixture('socketfilterfw-enabled.txt'))).toBe(true);
    expect(parseFirewallState(fixture('socketfilterfw-disabled.txt'))).toBe(false);
    expect(parseFirewallState('')).toBeNull();
  });
});

describe('link rung', () => {
  const active = parseIfconfig(fixture('ifconfig-en0.txt')) as InterfaceState;
  const idle = { ...(parseIfconfig(fixture('ifconfig-en0-down.txt')) as InterfaceState) };

  test('an IDLE interface is NOT REPORTED — it is neither a fault nor context', () => {
    // A laptop has several. A line each pushes the finding that matters down
    // the screen; demoting them to `info` was still noise in a quieter colour.
    const findings = linkFindings(
      stateWith({
        interfaces: new Map([
          ['en0', active],
          ['bridge0', idle],
        ]),
      }),
    );
    expect(findings.find((f) => f.key.includes('bridge0'))).toBeUndefined();
    expect(findings.find((f) => f.key.includes('en0'))).toBeDefined();
  });

  test('but the interface carrying the default route IS a fault when dead', () => {
    const findings = linkFindings(stateWith({ interfaces: new Map([['en0', idle]]) }));
    const en0 = findings.find((f) => f.key.includes('en0/check:carrier'));
    expect(en0?.severity).toBe('fault');
    expect(en0?.title).toContain('default route');
  });

  test('no active interface anywhere is the failing rung', () => {
    const findings = linkFindings(stateWith({ interfaces: new Map([['bridge0', idle]]) }));
    expect(byCheck(findings, 'carrier')?.rung).toBe('link');
    expect(findings.some((f) => f.severity === 'fault' && f.key.includes('all'))).toBe(true);
  });

  test('a served hotspot is reported', () => {
    const findings = linkFindings(
      stateWith({
        interfaces: new Map([
          ['en0', active],
          ['bridge100', active],
        ]),
      }),
    );
    expect(byCheck(findings, 'hotspot')?.title).toContain('serving a hotspot');
  });
});

describe('address rung', () => {
  test('a self-assigned address is a fault, and says DHCP did not answer', () => {
    const iface = parseIfconfig(fixture('ifconfig-en0-selfassigned.txt')) as InterfaceState;
    const f = byCheck(
      addressFindings(stateWith({ interfaces: new Map([['en0', iface]]) })),
      'assignment',
    );
    expect(f?.severity).toBe('fault');
    expect(f?.title).toContain('assigned itself');
    expect(f?.detail).toContain('169.254.113.7');
  });

  test('a carrier with no address at all is a fault', () => {
    const iface = {
      ...(parseIfconfig(fixture('ifconfig-en0.txt')) as InterfaceState),
      addresses: [],
    };
    const f = byCheck(
      addressFindings(stateWith({ interfaces: new Map([['en0', iface]]) })),
      'assignment',
    );
    expect(f?.severity).toBe('fault');
  });

  test('a routable address is not a fault', () => {
    const iface = parseIfconfig(fixture('ifconfig-en0.txt')) as InterfaceState;
    const f = byCheck(
      addressFindings(stateWith({ interfaces: new Map([['en0', iface]]) })),
      'assignment',
    );
    expect(f?.severity).toBe('info');
  });
});

describe('gateway rung', () => {
  test('no default route at all is a fault', async () => {
    const findings = await gatewayRung(stateWith({ routes: [] }), deps({}));
    expect(byCheck(findings, 'present')?.severity).toBe('fault');
  });

  test('an unresolvable gateway is a LAYER-2 fault, stated as such', async () => {
    const findings = await gatewayRung(
      stateWith({}),
      deps({ arp: { stdout: fixture('arp-incomplete.txt') }, ping: { code: 2 }, nc: { code: 1 } }),
    );
    const l2 = byCheck(findings, 'l2');
    expect(l2?.severity).toBe('fault');
    expect(l2?.detail).toContain('not an IP-level fault');
  });

  test('a gateway with no open port is NOT a fault — routers rarely hold one', async () => {
    const findings = await gatewayRung(
      stateWith({}),
      deps({
        arp: { stdout: fixture('arp-gateway.txt') },
        ping: { code: 0, stdout: 'time=1.0 ms' },
        nc: { code: 1 },
      }),
    );
    const reachable = byCheck(findings, 'reachable');
    expect(reachable?.severity).toBe('info');
    expect(reachable?.detail).toContain('NOT a fault');
  });
});

describe('transit rung', () => {
  const withIface = stateWith({
    interfaces: new Map([['en0', parseIfconfig(fixture('ifconfig-en0.txt')) as InterfaceState]]),
    routes: [
      ...ROUTES,
      { destination: 'default', gateway: 'link#27', flags: 'UCSIg', netif: 'utun4' },
    ],
  });

  test('default path fails, bound succeeds -> blame the OVERLAY not the carrier', async () => {
    // The bound probe must actually bind: `nc -s <physical address>` makes
    // macOS use that interface's scoped route table instead of the overlay's
    // default route. Without the -s the two probes are identical and this
    // distinction is impossible.
    const run = async (argv: readonly string[]) => {
      const bound = argv.includes('--interface');
      const isCurl = argv[0]?.includes('curl') ?? false;
      return {
        argv,
        // Only the interface-bound L7 probe succeeds.
        code: isCurl && bound ? 0 : 1,
        stdout: isCurl && bound ? 'ok\n__ws__:200 0 198.51.100.7' : '',
        stderr: '',
        timedOut: false,
        durationMs: 1,
      };
    };
    const findings = await transitRung(withIface, { run, deadline: Deadline.in(10_000) });
    expect(findings[0]?.severity).toBe('fault');
    expect(findings[0]?.title).toContain('works on the physical interface');
    expect(findings[0]?.detail).toContain('an overlay does');
  });

  test('nothing answers ANYWHERE is not "works" — unknown is not success', async () => {
    // With L4 skipped for a name target, a total failure produced verdict
    // `unknown`, which is not a fault — and a "not a fault" test called it
    // success. False reassurance is worse than the false alarm it replaced.
    const findings = await transitRung(
      withIface,
      deps({ ping: { code: 2 }, nc: { code: 1 }, curl: { code: 7 } }),
    );
    expect(findings[0]?.severity).toBe('fault');
    expect(findings[0]?.title).not.toContain('works');
  });

  test('both fail -> blame the carrier, explicitly not an overlay', async () => {
    const findings = await transitRung(
      withIface,
      deps({ ping: { code: 2 }, nc: { code: 1 }, curl: { code: 7 } }),
    );
    expect(findings[0]?.title).toContain('fails everywhere');
    expect(findings[0]?.detail).toContain('not an overlay');
  });

  test('with no physical default route, it says it CANNOT tell rather than guessing', async () => {
    const findings = await transitRung(
      // Only a tunnel default route: nothing to bind a comparison probe to.
      stateWith({
        routes: [{ destination: 'default', gateway: 'link#27', flags: 'UCSIg', netif: 'utun4' }],
      }),
      deps({ ping: { code: 2 }, nc: { code: 1 }, curl: { code: 7 } }),
    );
    expect(findings[0]?.detail).toContain('CANNOT say');
  });

  test('one target answering is enough — a single dead host is not an outage', async () => {
    const run = async (argv: readonly string[]) => {
      const isCurl = argv[0]?.includes('curl') ?? false;
      const isSecondTarget = argv.join(' ').includes('8.8.8.8');
      const ok = isCurl && isSecondTarget;
      return {
        argv,
        code: ok ? 0 : 1,
        stdout: ok ? 'ok\n__ws__:200 0 8.8.8.8' : '',
        stderr: '',
        timedOut: false,
        durationMs: 1,
      };
    };
    const findings = await transitRung(withIface, { run, deadline: Deadline.in(10_000) });
    expect(findings[0]?.severity).toBe('info');
  });

  test('THE LIE: L4 refused but L7 works is NOT an outage', async () => {
    // Observed live on a hotspot that refuses TCP/443 to a public resolver.
    // The rung reported "off-net transit fails everywhere" as the headline
    // while the captive and app rungs were reaching the internet over the same
    // path in the same run. Stopping at L4 is the mistake the depth primitive
    // exists to prevent, made one layer up.
    const findings = await transitRung(
      withIface,
      deps({
        ping: { code: 0, stdout: 'time=26.5 ms' },
        nc: { code: 1 },
        curl: { code: 0, stdout: 'ok\n__ws__:200 0 1.1.1.1' },
      }),
    );
    expect(findings[0]?.severity).toBe('info');
    expect(findings[0]?.title).toContain('works');
    expect(findings[0]?.depths?.verdict).not.toBe('port-filtered');
  });
});

describe('captive rung', () => {
  test('a 200 with the WRONG BODY is an interception fault', async () => {
    // The whole point: an intercepting portal returns a success status.
    const findings = await captiveRung(
      deps({ curl: { stdout: '<HTML>Sign in to continue</HTML>\n__ws__:200 0 198.51.100.9' } }),
    );
    expect(findings[0]?.severity).toBe('fault');
    expect(findings[0]?.title).toContain('captive portal');
    expect(findings[0]?.remediation).toContain('browser');
  });

  test('the expected body is no portal', async () => {
    const findings = await captiveRung(
      deps({ curl: { stdout: '<HTML><BODY>Success</BODY></HTML>\n__ws__:200 0 17.0.0.1' } }),
    );
    expect(findings[0]?.severity).toBe('info');
    expect(findings[0]?.title).toContain('No captive portal');
  });

  test('no answer rules interception neither in nor out', async () => {
    const findings = await captiveRung(deps({ curl: { code: 6, stderr: 'could not resolve' } }));
    expect(findings[0]?.severity).toBe('info');
    expect(findings[0]?.detail).toContain('could not be ruled in or out');
  });
});

describe('app rung', () => {
  test('a chain that does not verify is reported as interception', async () => {
    const findings = await appRung(deps({ curl: { stdout: '\n__ws__:200 60 198.51.100.9' } }));
    expect(findings[0]?.severity).toBe('fault');
    expect(findings[0]?.title).toContain('intercepted');
  });

  test('a verifying chain is not a fault', async () => {
    const findings = await appRung(deps({ curl: { stdout: 'ok\n__ws__:200 0 198.51.100.9' } }));
    expect(findings[0]?.severity).toBe('info');
  });
});

describe('posture rung', () => {
  test('an unreadable packet filter is UNKNOWN, never "no rules"', async () => {
    // Same distinction as the overlay blind spot: absent data is not absence
    // of a cause. A pf rule that would explain a filtered port is invisible
    // here, and saying nothing would imply there is nothing to say.
    const findings = await postureRung(
      deps({
        socketfilterfw: { stdout: fixture('socketfilterfw-enabled.txt') },
        pfctl: { code: 1, stderr: 'pfctl: /dev/pf: Permission denied' },
      }),
    );
    const pf = findings.find((f) => f.key.includes('packet-filter'));
    expect(pf?.title).toContain('could not be read');
    expect(pf?.detail).toContain('Unknown, not absent');
    expect(pf?.remediation).toContain('sudo pfctl');
  });

  test('firewall state is context, never a fault on its own', async () => {
    const findings = await postureRung(
      deps({
        socketfilterfw: { stdout: fixture('socketfilterfw-enabled.txt') },
        pfctl: { code: 1, stderr: 'denied' },
      }),
    );
    expect(findings.every((f) => f.severity === 'info')).toBe(true);
    expect(findings.find((f) => f.key.includes('application-firewall'))?.detail).toContain(
      'filtered',
    );
  });
});
