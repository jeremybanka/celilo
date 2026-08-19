/**
 * §3 — the overlay, resolver and resolution rungs, driven end to end from the
 * captured fixtures through the real parsers.
 *
 * The state these fixtures encode is the founding observation, so these tests
 * are also the record of what wellspring is supposed to say about it:
 *
 * - an overlay-supplied resolver outranks a configured one nobody remembers
 *   setting,
 * - the configured one is not what DHCP offered,
 * - the overlay resolver answers nothing,
 * - and `wg show` cannot see the tunnel at all.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Deadline } from '../exec';
import type { Finding } from '../findings';
import { type SystemState, readSystemState } from '../state';
import { type FakeResponse, fakeRunner } from '../test-support';
import {
  blindSpotCause,
  dnsStormFinding,
  egressIdentityFinding,
  overlayFindings,
  overlayRung,
} from './overlay';
import { resolutionRung, scopeByNameserver } from './resolution';
import { dhcpDivergenceFindings, effectiveResolvers, overlayPrecedenceFindings } from './resolver';

const FIXTURES = join(import.meta.dir, '..', '..', 'test-fixtures');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf-8');

/** The machine the fixtures came from, as the state readers see it. */
const BASE_COMMANDS: Record<string, FakeResponse> = {
  'scutil --nc list': { stdout: fixture('scutil-nc-list.txt') },
  'scutil --dns': { stdout: fixture('scutil-dns.txt') },
  'netstat -rn': { stdout: fixture('netstat-rn.txt') },
  '-listnetworkserviceorder': { stdout: fixture('networksetup-serviceorder.txt') },
  'wg show': { stdout: fixture('wg-show-empty.txt') },
  '-getdnsservers Wi-Fi': { stdout: '192.0.2.151\n' },
  '-getdnsservers': { stdout: "There aren't any DNS Servers set on that service.\n" },
  'getsummary en0': { stdout: fixture('ipconfig-getsummary-en0.txt') },
  getsummary: { stdout: '' },
};

async function fixtureState(
  wgNames: Record<string, string> = {},
  tunnels: string[] = [],
): Promise<SystemState> {
  return readSystemState(fakeRunner(BASE_COMMANDS), Deadline.in(10_000), {
    readWgNames: () => ({ names: new Map(Object.entries(wgNames)), tunnels }),
    // Pinned: otherwise the result depends on whether the helper happens to be
    // installed on the machine running the tests.
    checkTheHelper: () => 'absent',
    // Pinned for the same reason: the machine running the tests may have real
    // resolver overrides, and a fixture that reads them is not a fixture.
    readEtcResolver: () => [],
  });
}

const titles = (findings: Finding[]): string => findings.map((f) => f.title).join('\n');
const byCheck = (findings: Finding[], check: string): Finding | undefined =>
  findings.find((f) => f.key.endsWith(`/check:${check}`));

describe('state is read once and parsed consistently', () => {
  test('every source parses', async () => {
    const state = await fixtureState();
    expect(state.connections).toHaveLength(3);
    expect(state.dns.resolvers).toHaveLength(5);
    expect(state.routes.length).toBeGreaterThan(0);
    expect(state.services).toHaveLength(6);
    expect(state.configuredDns.get('Wi-Fi')).toEqual(['192.0.2.151']);
    expect(state.dhcp.get('en0')?.dhcpNameservers).toEqual(['192.0.2.1', '198.51.100.65']);
  });

  test('wg ran and saw nothing — access ok, but blind', async () => {
    const state = await fixtureState();
    expect(state.wgAccess).toBe('ok');
    expect(state.wg).toEqual([]);
  });
});

describe('overlay rung', () => {
  test('§3.3 — the blind spot is reported as a blind spot, not as health', async () => {
    const findings = overlayFindings(await fixtureState());
    const blindSpot = byCheck(findings, 'inspectable');
    expect(blindSpot?.severity).toBe('warn');
    expect(blindSpot?.title).toContain('Cannot verify');
    expect(blindSpot?.detail).toContain('GUI application');
    expect(blindSpot?.remediation).toContain('wg-quick');
  });

  test('§3.3 — routes are STILL reported while the tunnel is uninspectable', async () => {
    // The blind spot must not swallow the evidence that does exist.
    const findings = overlayFindings(await fixtureState());
    const claim = byCheck(findings, 'route-claim');
    expect(claim?.title).toContain('default route');
    expect(claim?.detail).toContain('utun4');
  });

  test('the route claim is stated as a claim, not as carriage', async () => {
    const claim = byCheck(overlayFindings(await fixtureState()), 'route-claim');
    expect(claim?.detail).toContain('not evidence that traffic moves');
    expect(claim?.severity).toBe('info');
  });

  test('only connected tunnels are assessed', async () => {
    const findings = overlayFindings(await fixtureState());
    expect(titles(findings)).toContain('overlay-local');
    expect(titles(findings)).not.toContain('overlay-remote');
    expect(titles(findings)).not.toContain('MeshVPN');
  });

  test('a stale handshake is a fault even though everything else looks up', async () => {
    const state = await fixtureState();
    const withWg: SystemState = {
      ...state,
      wg: [
        {
          name: 'overlay-local',
          peers: [
            {
              publicKey: 'PEERkeyAAA=',
              allowedIps: ['0.0.0.0/0'],
              latestHandshakeSec: 4 * 3600,
              transferRx: '0 B',
              transferTx: '148 B',
            },
          ],
        },
      ],
    };
    const handshake = byCheck(overlayFindings(withWg), 'handshake');
    expect(handshake?.severity).toBe('fault');
    expect(handshake?.title).toContain('not passing traffic');
    // And the blind-spot finding must be gone: the data is there now.
    expect(byCheck(overlayFindings(withWg), 'inspectable')).toBeUndefined();
  });

  test('a wg-quick tunnel is assessed even though scutil cannot see it', async () => {
    // THE POST-MIGRATION CASE. `wg-quick` tunnels are plain utun devices, not
    // network services, so they never appear in `scutil --nc list`. Walking
    // only the scutil list means the handshake check silently stops running the
    // moment a tunnel is migrated — reporting nothing about the exact signal
    // the migration was performed to obtain.
    const state = await fixtureState({ utun9: 'wg-local' });
    const migrated: SystemState = {
      ...state,
      // No scutil connection for it at all, as after a real migration.
      connections: state.connections.filter((c) => c.state !== 'Connected'),
      wg: [
        {
          name: 'utun9',
          peers: [{ publicKey: 'k=', allowedIps: ['0.0.0.0/0'], latestHandshakeSec: 4 * 3600 }],
        },
      ],
    };
    const handshake = byCheck(overlayFindings(migrated), 'handshake');
    expect(handshake?.severity).toBe('fault');
    expect(handshake?.title).toContain('not passing traffic');
  });

  test('findings are keyed by the LOGICAL tunnel name, not the utun number', async () => {
    // utun numbering shifts with the order tunnels came up, so keying on it
    // would break key stability across runs.
    const state = await fixtureState({ utun9: 'wg-local' });
    const migrated: SystemState = {
      ...state,
      connections: [],
      wg: [{ name: 'utun9', peers: [{ publicKey: 'k=', allowedIps: [], latestHandshakeSec: 30 }] }],
    };
    const handshake = byCheck(overlayFindings(migrated), 'handshake');
    expect(handshake?.key).toContain('wg-local');
    expect(handshake?.key).not.toContain('utun9');
    expect(handshake?.title).toContain('wg-local');
  });

  test('a GUI tunnel NEVER borrows another tunnel’s handshake', async () => {
    // There used to be a positional `?? state.wg[0]` fallback here. With a GUI
    // tunnel connected and an unrelated wg-quick tunnel up, it attributed the
    // wg-quick tunnel's healthy handshake to the GUI tunnel — inventing health
    // out of a different tunnel's data.
    const state = await fixtureState({ utun9: 'wg-something-else' });
    const mixed: SystemState = {
      ...state,
      wg: [{ name: 'utun9', peers: [{ publicKey: 'k=', allowedIps: [], latestHandshakeSec: 5 }] }],
    };
    const findings = overlayFindings(mixed);
    // The GUI tunnel is still a blind spot...
    expect(byCheck(findings, 'inspectable')?.title).toContain('overlay-local');
    // ...and the wg-quick tunnel is reported under its OWN name.
    const handshake = findings.find((f) => f.key.includes('wg-something-else'));
    expect(handshake?.title).toContain('wg-something-else');
    expect(titles(findings)).not.toContain('"overlay-local" handshook');
  });

  test('a wg-quick tunnel that is up but UNREADABLE is reported, with the right cause', async () => {
    // `wg show` is refused unprivileged: /var/run/wireguard/<iface>.sock is
    // root-owned and not group-readable. wellspring can still LIST the run
    // directory, so it knows the tunnel is up and what it is called.
    const state = await fixtureState({}, ['wg-local']);
    const denied: SystemState = {
      ...state,
      connections: [],
      wg: [],
      wgAccess: 'denied',
    };
    const f = byCheck(overlayFindings(denied), 'inspectable');
    expect(f?.title).toContain('wg-local');
    expect(f?.detail).toContain('refused');
    // The cause must NOT be misattributed to GUI management: telling the
    // operator to migrate a tunnel that is already wg-quick-managed sends them
    // to redo work they have finished.
    expect(f?.detail).not.toContain('GUI application');
    expect(f?.detail).toContain('already CLI-managed');
    expect(f?.remediation).toContain('sudo wg show');
  });

  test('a blind spot the QUICK TIER CHOSE is coverage, not a warning', async () => {
    // The quick run already states, in rungsSkipped and in the coverage line,
    // that it did not look at the expensive half. Reporting the consequence a
    // second time as a `warn` drove the menu bar icon to `!` permanently on a
    // machine whose tunnel was fine — over a remediation reading "Nothing to
    // fix". Every OTHER cause is a blind spot nobody chose, and stays `warn`.
    const state = await fixtureState({}, ['wg-local']);
    const base: SystemState = { ...state, connections: [], wg: [], wgAccess: 'denied' };

    const skipped = byCheck(
      overlayFindings({ ...base, wgHelperSkipped: true, helperStatus: 'installed' }),
      'inspectable',
    );
    expect(skipped?.severity).toBe('info');
    expect(skipped?.remediation).toContain('Nothing to fix');

    const notSkipped = byCheck(
      overlayFindings({ ...base, wgHelperSkipped: false, helperStatus: 'absent' }),
      'inspectable',
    );
    expect(notSkipped?.severity).toBe('warn');
  });

  test('a readable wg-quick tunnel does not also produce an unreadable finding', async () => {
    const state = await fixtureState({ utun9: 'wg-local' }, ['wg-local']);
    const readable: SystemState = {
      ...state,
      connections: [],
      wg: [{ name: 'utun9', peers: [{ publicKey: 'k=', allowedIps: [], latestHandshakeSec: 20 }] }],
    };
    const findings = overlayFindings(readable);
    expect(byCheck(findings, 'inspectable')).toBeUndefined();
    expect(byCheck(findings, 'handshake')?.severity).toBe('info');
  });

  test('the three reasons the handshake can be missing are kept distinct', async () => {
    const base = await fixtureState();
    const denied = blindSpotCause({ ...base, wgAccess: 'denied' });
    const missing = blindSpotCause({ ...base, wgAccess: 'unavailable' });
    const gui = blindSpotCause({ ...base, wgAccess: 'ok' });
    expect(denied.remediation).toContain('sudo wg show');
    expect(missing.remediation).toContain('brew install');
    expect(gui.remediation).toContain('Migrate the tunnel');
    expect(new Set([denied.why, missing.why, gui.why]).size).toBe(3);
  });

  test('an interface with no peers is a fault, not silence', async () => {
    const state = await fixtureState({ utun9: 'wg-local' });
    const noPeers: SystemState = {
      ...state,
      connections: [],
      wg: [{ name: 'utun9', peers: [] }],
    };
    const peers = byCheck(overlayFindings(noPeers), 'peers');
    expect(peers?.severity).toBe('fault');
    expect(peers?.title).toContain('no peers configured');
  });

  test('a fresh handshake is reported, and is not a fault', async () => {
    const state = await fixtureState();
    const withWg: SystemState = {
      ...state,
      wg: [
        {
          name: 'overlay-local',
          peers: [{ publicKey: 'k=', allowedIps: [], latestHandshakeSec: 30 }],
        },
      ],
    };
    expect(byCheck(overlayFindings(withWg), 'handshake')?.severity).toBe('info');
  });

  test('§3.2 — matching egress identities are INDETERMINATE, not corroboration', async () => {
    const state = await fixtureState();
    const sameEitherWay = fakeRunner({
      curl: { stdout: '198.51.100.7\n__ws__:200 0 198.51.100.7' },
    });
    const egress = await egressIdentityFinding(state, {
      run: sameEitherWay,
      deadline: Deadline.in(10_000),
      egressUrl: 'https://egress.example',
    });
    expect(egress?.title).toContain('indeterminate');
    expect(egress?.detail).toContain('NOT evidence');
  });

  test('§3.2 — differing egress identities do corroborate the overlay', async () => {
    const state = await fixtureState();
    let call = 0;
    const differing = async (argv: readonly string[]) => {
      const bound = argv.includes('--interface');
      call += 1;
      return {
        argv,
        code: 0,
        stdout: `${bound ? '198.51.100.9' : '198.51.100.7'}\n__ws__:200 0 198.51.100.1`,
        stderr: '',
        timedOut: false,
        durationMs: call,
      };
    };
    const egress = await egressIdentityFinding(state, {
      run: differing,
      deadline: Deadline.in(10_000),
      egressUrl: 'https://egress.example',
    });
    expect(egress?.title).toContain('corroborates');
  });

  test('§3.2 — the probe binds to the PHYSICAL default route, not the tunnel', async () => {
    const state = await fixtureState();
    const runner = fakeRunner({ curl: { stdout: '198.51.100.7\n__ws__:200 0 198.51.100.7' } });
    await egressIdentityFinding(state, {
      run: runner,
      deadline: Deadline.in(10_000),
      egressUrl: 'https://egress.example',
    });
    expect(runner.calls.join('\n')).toContain('--interface en0');
    expect(runner.calls.join('\n')).not.toContain('--interface utun4');
  });

  test('a failed egress probe claims nothing in either direction', async () => {
    const state = await fixtureState();
    const egress = await egressIdentityFinding(state, {
      run: fakeRunner({ curl: { code: 6, stderr: 'could not resolve host' } }),
      deadline: Deadline.in(10_000),
      egressUrl: 'https://egress.example',
    });
    expect(egress?.severity).toBe('info');
    expect(egress?.title).toContain('could not be determined');
  });

  test('the whole rung runs without touching the network beyond the egress probe', async () => {
    const runner = fakeRunner({ curl: { stdout: '198.51.100.7\n__ws__:200 0 198.51.100.7' } });
    const findings = await overlayRung(await fixtureState(), {
      run: runner,
      deadline: Deadline.in(10_000),
      egressUrl: 'https://egress.example',
    });
    expect(findings.length).toBeGreaterThanOrEqual(3);
    expect(runner.calls.every((c) => c.includes('curl'))).toBe(true);
  });
});

describe('resolver rung', () => {
  test('§3.4 — the effective set is ordered by precedence, mdns excluded', async () => {
    const effective = effectiveResolvers(await fixtureState());
    expect(effective.map((r) => r.nameservers.join(','))).toEqual(['203.0.113.13', '192.0.2.151']);
    expect(effective[0]?.order).toBeLessThan(effective[1]?.order ?? 0);
  });

  test('§3.5 — a configured resolver DHCP never offered is reported, with both values', async () => {
    const divergence = dhcpDivergenceFindings(await fixtureState());
    expect(divergence).toHaveLength(1);
    const wifi = divergence[0];
    expect(wifi?.key).toBe('resolver:Wi-Fi/check:dhcp-divergence');
    expect(wifi?.detail).toContain('192.0.2.151');
    expect(wifi?.detail).toContain('198.51.100.65');
    expect(wifi?.remediation).toContain('Empty');
  });

  test('§3.5 — the check is stateless: it needs only the current lease and config', async () => {
    // Same inputs twice, same finding key. Nothing here consults history.
    const a = dhcpDivergenceFindings(await fixtureState());
    const b = dhcpDivergenceFindings(await fixtureState());
    expect(a.map((f) => f.key)).toEqual(b.map((f) => f.key));
  });

  test('§3.5 — a wg-quick-imposed resolver is NOT reported as a forgotten override', async () => {
    // wg-quick rewrites the configured resolver on EVERY service and restores
    // it on `down`. Offering `networksetup -setdnsservers … Empty` here would
    // break the tunnel's DNS — a harmful remediation is worse than none.
    const state = await fixtureState({}, ['wg-local']);
    const imposed: SystemState = {
      ...state,
      configuredDns: new Map(state.services.map((s) => [s.name, ['203.0.113.13']])),
    };
    const f = dhcpDivergenceFindings(imposed).find((x) => x.key.includes('Wi-Fi'));
    expect(f?.severity).toBe('info');
    expect(f?.title).toContain('imposed by the active wg-quick tunnel');
    // The values belong in the title: a list view has to answer "disagree how?"
    expect(f?.title).toContain('203.0.113.13');
    expect(f?.remediation).toContain('wg-quick down wg-local');
    expect(f?.remediation).not.toContain('setdnsservers');
    // And it must still say why this becomes a real fault later.
    expect(f?.detail).toContain('without a clean teardown');
  });

  test('§3.5 — the divergence is stated symmetrically, not as "the host is wrong"', async () => {
    // The host-side resolver was a deliberate internal one on the machine this
    // was built against, and the DHCP server was the side that was wrong.
    // Offering only the revert would have destroyed internal name resolution
    // AND silenced this finding, since the two would then agree.
    const f = dhcpDivergenceFindings(await fixtureState()).find((x) => x.key.includes('Wi-Fi'));
    // Symmetric wording, and the actual values, both in the title.
    expect(f?.title).toContain('192.0.2.151');
    expect(f?.title).toContain('DHCP lease offers');
    expect(f?.title).not.toContain('override');
    // Both directions offered, host-side one carrying its consequence.
    expect(f?.remediation).toContain('Fix the DHCP server');
    expect(f?.remediation).toContain('setdnsservers');
    expect(f?.remediation).toContain('DROPS');
    expect(f?.detail).toContain('depends on intent');
    // Not runnable as a single command, so it must not be offered as one.
    expect(f?.actionable).toBe(false);
  });

  test('§3.5 — with no wg-quick tunnel up, the same state IS a forgotten override', async () => {
    const state = await fixtureState();
    const handSet: SystemState = {
      ...state,
      configuredDns: new Map(state.services.map((s) => [s.name, ['203.0.113.13']])),
    };
    const f = dhcpDivergenceFindings(handSet).find((x) => x.key.includes('Wi-Fi'));
    expect(f?.severity).toBe('warn');
    expect(f?.remediation).toContain('setdnsservers');
  });

  test('§3.5 — an override on ONE service is a hand-set override even with a tunnel up', async () => {
    // The wg-quick signature is "identical across every service". A single
    // service diverging is a person, not the tunnel.
    const state = await fixtureState({}, ['wg-local']);
    const oneOff: SystemState = {
      ...state,
      configuredDns: new Map([['Wi-Fi', ['203.0.113.99']]]),
    };
    const f = dhcpDivergenceFindings(oneOff).find((x) => x.key.includes('Wi-Fi'));
    expect(f?.severity).toBe('warn');
  });

  test('§3.5 — a service that defers to DHCP is not a divergence', async () => {
    const state = await fixtureState();
    const deferring: SystemState = { ...state, configuredDns: new Map([['Wi-Fi', []]]) };
    expect(dhcpDivergenceFindings(deferring)).toEqual([]);
  });

  test('§3.5 — configured resolvers matching the offer is not a divergence', async () => {
    const state = await fixtureState();
    const matching: SystemState = {
      ...state,
      configuredDns: new Map([['Wi-Fi', ['192.0.2.1', '198.51.100.65']]]),
    };
    expect(dhcpDivergenceFindings(matching)).toEqual([]);
  });

  test('§3.6 — the overlay resolver is named as displacing the configured one', async () => {
    const findings = overlayPrecedenceFindings(await fixtureState());
    expect(findings).toHaveLength(1);
    const f = findings[0];
    expect(f?.title).toContain('answers before the configured one');
    expect(f?.detail).toContain('203.0.113.13');
    expect(f?.detail).toContain('utun4');
    // It must name what it displaces, and for which domains.
    expect(f?.detail).toContain('192.0.2.151');
    expect(f?.title).toContain('all queries');
  });

  test('§3.6 — no finding when no overlay resolver outranks anything', async () => {
    const state = await fixtureState();
    const noOverlay: SystemState = {
      ...state,
      dns: { ...state.dns, resolvers: state.dns.resolvers.filter((r) => r.ifName !== 'utun4') },
    };
    expect(overlayPrecedenceFindings(noOverlay)).toEqual([]);
  });
});

describe('resolution rung', () => {
  const deps = (dig: Record<string, FakeResponse>) => ({
    run: fakeRunner({ ...dig, ping: { code: 0, stdout: 'time=1.0 ms' }, nc: { code: 0 } }),
    deadline: Deadline.in(10_000),
  });

  test('§3.7 — THE FOUNDING OBSERVATION: two green depths above a dead service', async () => {
    const findings = await resolutionRung(
      await fixtureState(),
      deps({
        '@203.0.113.13': { stdout: fixture('dig-empty-noerror.txt') },
        '@192.0.2.151': { stdout: fixture('dig-answer.txt') },
      }),
    );
    const overlay = findings.find((f) => f.key.includes('203.0.113.13'));
    const configured = findings.find((f) => f.key.includes('192.0.2.151'));

    expect(overlay?.severity).toBe('fault');
    expect(overlay?.title).toContain('reachable but does not answer');
    expect(overlay?.depths?.verdict).toBe('service-misconfigured');
    // The distinction the whole tool turns on:
    expect(overlay?.detail).toContain('NOT unreachable');

    expect(configured?.severity).toBe('info');
    expect(configured?.depths?.verdict).toBe('healthy');
  });

  test('a PUBLIC resolver is not faulted for a private zone it never claimed', async () => {
    // Observed on a hotspot: wg-quick sets `search domain lunacycle.net` on
    // every service via networksetup, which made every resolver on the machine
    // look scoped to it — so the tool asked Cloudflare for the SOA of a private
    // zone and would have called the NXDOMAIN a fault. A search domain is a
    // name-completion suffix, NOT a claim of authority.
    const state = await fixtureState();
    const searchListEverywhere: SystemState = {
      ...state,
      dns: {
        ...state.dns,
        // A plain primary resolver: no interface, no Supplemental/Scoped flag,
        // just a system-wide search domain sitting next to it.
        resolvers: [
          {
            index: 1,
            nameservers: ['198.51.100.1'],
            searchDomains: ['overlay.example'],
            flags: ['Request A records'],
          },
        ],
        scoped: [],
      },
    };
    const findings = await resolutionRung(searchListEverywhere, {
      run: fakeRunner({
        ping: { code: 0, stdout: 'time=1.0 ms' },
        nc: { code: 0 },
        'overlay.example SOA': { stdout: fixture('dig-empty-noerror.txt') },
        dig: { stdout: fixture('dig-answer.txt') },
      }),
      deadline: Deadline.in(10_000),
    });
    const f = findings[0];
    expect(f?.severity).not.toBe('fault');
    expect(f?.detail).toContain('not declared to serve that domain');
    expect(f?.detail).toContain('NOT a fault');
  });

  test('a DECLARED resolver IS faulted for the same failure', async () => {
    // Same zone, same empty answer — the only difference is that this resolver
    // is scoped to it. That difference is the whole point.
    const findings = await resolutionRung(await fixtureState(), {
      run: fakeRunner({
        ping: { code: 0, stdout: 'time=1.0 ms' },
        nc: { code: 0 },
        'overlay.example SOA': { stdout: fixture('dig-empty-noerror.txt') },
        dig: { stdout: fixture('dig-answer.txt') },
      }),
      deadline: Deadline.in(10_000),
    });
    const overlay = findings.find((f) => f.key.includes('203.0.113.13'));
    expect(overlay?.severity).toBe('fault');
    expect(overlay?.title).toContain('the zone it is installed for');
  });

  test('faults sort ahead of healthy resolvers', async () => {
    const findings = await resolutionRung(
      await fixtureState(),
      deps({
        '@203.0.113.13': { stdout: fixture('dig-empty-noerror.txt') },
        '@192.0.2.151': { stdout: fixture('dig-answer.txt') },
      }),
    );
    expect(findings[0]?.severity).toBe('fault');
  });

  test('§3.7 — response codes are distinguished, not collapsed into "failed"', async () => {
    const findings = await resolutionRung(
      await fixtureState(),
      deps({ dig: { stdout: fixture('dig-servfail.txt') } }),
    );
    expect(titles(findings)).toContain('reachable but does not answer');
    expect(findings.every((f) => f.detail?.includes('SOA') || f.detail?.includes('A —'))).toBe(
      true,
    );
  });

  test('a resolver that drops ICMP but answers is HEALTHY', async () => {
    const findings = await resolutionRung(await fixtureState(), {
      run: fakeRunner({
        ping: { code: 2 },
        nc: { code: 0 },
        dig: { stdout: fixture('dig-answer.txt') },
      }),
      deadline: Deadline.in(10_000),
    });
    expect(findings.every((f) => f.severity === 'info')).toBe(true);
    expect(titles(findings)).toContain('ICMP filtered');
  });

  test('a filtered port is reported as filtered, not as a dead host', async () => {
    const findings = await resolutionRung(await fixtureState(), {
      run: fakeRunner({
        ping: { code: 0, stdout: 'time=1.0 ms' },
        nc: { code: 1 },
        dig: { stdout: fixture('dig-no-reply.txt'), code: 9 },
      }),
      deadline: Deadline.in(10_000),
    });
    expect(titles(findings)).toContain('is filtered');
    expect(titles(findings)).not.toContain('unreachable');
  });

  test('a resolver scoped ONLY in the interface-scoped section is still asked its own domain', async () => {
    // The overlay resolver appears twice in `scutil --dns`: unscoped in the
    // default set (where it outranks everything) and scoped to its domain in
    // the scoped section. Asking it about `example.com` — which it forwards
    // correctly — reports it healthy; asking it about the domain it was
    // installed for is what catches the founding observation.
    const runner = fakeRunner({
      ping: { code: 0, stdout: 'time=1.0 ms' },
      nc: { code: 0 },
      dig: { stdout: fixture('dig-answer.txt') },
    });
    await resolutionRung(await fixtureState(), { run: runner, deadline: Deadline.in(10_000) });
    const digCalls = runner.calls.filter((c) => c.includes('dig'));
    expect(digCalls.some((c) => c.includes('@203.0.113.13 overlay.example SOA'))).toBe(true);
    // The host-configured resolver has no scope, so it keeps the fallback name.
    expect(digCalls.some((c) => c.includes('@192.0.2.151 example.com A'))).toBe(true);
  });

  test('the scope index only borrows a domain for the SAME nameserver', () => {
    const empty = scopeByNameserver({
      dns: { resolvers: [], scoped: [] },
    } as unknown as SystemState);
    expect(empty.size).toBe(0);
  });

  test('an .arpa scope is not used as a probe name', async () => {
    const state = await fixtureState();
    const arpaOnly: SystemState = {
      ...state,
      dns: {
        ...state.dns,
        scoped: state.dns.scoped.map((r) => ({ ...r, searchDomains: ['10.in-addr.arpa'] })),
      },
    };
    const runner = fakeRunner({
      ping: { code: 0, stdout: 'time=1.0 ms' },
      nc: { code: 0 },
      dig: { stdout: fixture('dig-answer.txt') },
    });
    await resolutionRung(arpaOnly, { run: runner, deadline: Deadline.in(10_000) });
    expect(runner.calls.join('\n')).not.toContain('in-addr.arpa SOA');
  });

  test('THE FOUNDING OBSERVATION, exactly — the scoped domain returns nothing', async () => {
    const findings = await resolutionRung(await fixtureState(), {
      run: fakeRunner({
        ping: { code: 0, stdout: 'time=1.0 ms' },
        nc: { code: 0 },
        'overlay.example SOA': { stdout: fixture('dig-empty-noerror.txt') },
        dig: { stdout: fixture('dig-answer.txt') },
      }),
      deadline: Deadline.in(10_000),
    });
    const overlay = findings.find((f) => f.key.includes('203.0.113.13'));
    expect(overlay?.severity).toBe('fault');
    expect(overlay?.depths?.verdict).toBe('service-misconfigured');
    expect(overlay?.detail).toContain('overlay.example');
  });

  test('each resolver address produces exactly one finding, with a stable key', async () => {
    const run = async () =>
      resolutionRung(await fixtureState(), deps({ dig: { stdout: fixture('dig-answer.txt') } }));
    const first = await run();
    const second = await run();
    expect(first).toHaveLength(2);
    expect(first.map((f) => f.key).sort()).toEqual(second.map((f) => f.key).sort());
    expect(new Set(first.map((f) => f.key)).size).toBe(2);
  });
});

describe('the wg-show helper path', () => {
  test('with the helper ABSENT, the remediation is to install it', async () => {
    const state = await fixtureState();
    const denied: SystemState = { ...state, wgAccess: 'denied', helperStatus: 'absent' };
    const cause = blindSpotCause(denied);
    expect(cause.remediation).toContain('install-helper');
    expect(cause.why).toContain('not installed');
  });

  test('with the helper UNSAFE, reinstalling is the answer — not a fallback', async () => {
    // A helper the invoking user could modify is a security fault. Falling
    // back to using it anyway would be the whole vulnerability.
    const state = await fixtureState();
    const denied: SystemState = { ...state, wgAccess: 'denied', helperStatus: 'unsafe' };
    expect(blindSpotCause(denied).why).toContain('FAILED its ownership and mode check');
  });

  test('with the helper INSTALLED and still denied, it points at sudoers', async () => {
    // Telling the operator to install a helper they already installed is the
    // "redo work you have finished" failure, one layer along.
    const state = await fixtureState();
    const denied: SystemState = { ...state, wgAccess: 'denied', helperStatus: 'installed' };
    const cause = blindSpotCause(denied);
    expect(cause.remediation).toContain('/etc/sudoers.d/wellspring');
    expect(cause.remediation).not.toContain('install-helper');
  });
});

/**
 * The wg-quick DNS re-application storm.
 *
 * The founding observation for this one: `wg-quick up wg-local` ran for 5h31m
 * re-applying its resolver to all 5 network services every ~2 seconds, which
 * held airportd at 66.7% CPU and load average at 122. Wellspring had started
 * that tunnel itself and said nothing about it for the whole 5h31m, because the
 * behaviour was a footnote on the status finding rather than a finding.
 */
describe('overlay rung — the DNS storm', () => {
  /**
   * State with a chosen resolver per service.
   *
   * Built key-by-key rather than by spreading BASE_COMMANDS, because
   * `fakeRunner` matches the FIRST key that is a substring of the command:
   * a per-service override appended after the catch-all `-getdnsservers`
   * would never be reached, and the test would silently measure the
   * catch-all instead of what it names.
   */
  async function stateWithResolvers(
    perService: Record<string, string>,
    tunnels: string[] = ['wg-local'],
  ): Promise<SystemState> {
    const table: Record<string, FakeResponse> = {};
    for (const [service, resolver] of Object.entries(perService)) {
      table[`-getdnsservers ${service}`] = { stdout: `${resolver}\n` };
    }
    table['-getdnsservers'] = { stdout: "There aren't any DNS Servers set on that service.\n" };
    for (const [k, v] of Object.entries(BASE_COMMANDS)) {
      if (!k.startsWith('-getdnsservers')) table[k] = v;
    }
    return readSystemState(fakeRunner(table), Deadline.in(10_000), {
      readWgNames: () => ({ names: new Map(), tunnels }),
      checkTheHelper: () => 'absent',
      readEtcResolver: () => [],
    });
  }

  /** Every service reporting the SAME resolver: what `set_dns` produces. */
  const stormState = (tunnels: string[] = ['wg-local']): Promise<SystemState> =>
    stateWithResolvers(
      { 'USB-C LAN': '10.0.10.13', 'Thunderbolt Bridge': '10.0.10.13', 'Wi-Fi': '10.0.10.13' },
      tunnels,
    );

  test('uniform resolvers plus a wg-quick tunnel is reported as the storm', async () => {
    const storm = dnsStormFinding(await stormState());
    expect(storm).not.toBeNull();
    expect(storm?.severity).toBe('warn');
    expect(storm?.title).toContain('wg-local');
    expect(storm?.title).toContain('every network service');
  });

  test('it names the cost, because the cost is the whole point', async () => {
    const storm = dnsStormFinding(await stormState());
    // Four networksetup execs per service per pass, every ~2s.
    expect(storm?.detail).toContain('networksetup');
    expect(storm?.detail).toContain('per minute');
    expect(storm?.detail).toContain('airportd');
  });

  test('the remediation is /etc/resolver, and warns off kill -9', async () => {
    const storm = dnsStormFinding(await stormState());
    expect(storm?.remediation).toContain('/etc/resolver');
    expect(storm?.remediation).toContain('kill -STOP');
    expect(storm?.remediation).toContain('Do not use kill -9');
  });

  test('it is observational — wellspring does not act on it', async () => {
    // Bringing the tunnel down cuts the operator's route to the fleet, and an
    // over-eager overlay rung is what started this whole incident.
    expect((await dnsStormFinding(await stormState()))?.actionable).toBe(false);
  });

  test('no wg-quick tunnel means no storm, however uniform the resolvers', async () => {
    expect(dnsStormFinding(await stormState([]))).toBeNull();
  });

  test('resolvers that DISAGREE are configuration, not the storm', async () => {
    // The real discriminator. `set_dns` writes one value to every service, so
    // a service that differs proves nobody is broadcasting. This case needs the
    // FIRST service to carry a resolver — otherwise the empty-guard returns
    // first and the uniformity check is never reached, which is exactly how
    // this test escaped the first time it was written.
    const mixed = await stateWithResolvers({
      'USB-C LAN': '10.0.10.13',
      'Thunderbolt Bridge': '10.0.10.13',
      'Wi-Fi': '192.168.0.151',
    });
    expect(dnsStormFinding(mixed)).toBeNull();
  });

  test('a machine with ONE service cannot trip it', async () => {
    // With a single service "every service agrees" is vacuously true, so the
    // uniformity signal carries no information and a laptop with only Wi-Fi
    // plus any wg-quick tunnel would be reported as storming. Uniformity is
    // evidence only when there was something for it to disagree with.
    const table: Record<string, FakeResponse> = {
      '-getdnsservers': { stdout: '10.0.10.13\n' },
      ...Object.fromEntries(
        Object.entries(BASE_COMMANDS).filter(([k]) => !k.startsWith('-getdnsservers')),
      ),
      '-listnetworkserviceorder': {
        stdout:
          'An asterisk (*) denotes that a network service is disabled.\n' +
          '(1) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)\n\n',
      },
    };
    const single = await readSystemState(fakeRunner(table), Deadline.in(10_000), {
      readWgNames: () => ({ names: new Map(), tunnels: ['wg-local'] }),
      checkTheHelper: () => 'absent',
      readEtcResolver: () => [],
    });
    expect(single.services.filter((svc) => svc.device !== '')).toHaveLength(1);
    expect(dnsStormFinding(single)).toBeNull();
  });

  test('the ordinary fixture machine does NOT trip it', async () => {
    // Wi-Fi alone carries a resolver there. Uniformity is the signal, and a
    // check that fires on a healthy machine is worse than no check.
    expect(dnsStormFinding(await fixtureState({}, ['wg-local']))).toBeNull();
  });

  test('the storm reaches the assembled rung, not just its own function', async () => {
    const keys = overlayFindings(await stormState()).map((f) => f.key);
    expect(keys).toContain('overlay:dns/check:storm');
  });
});
