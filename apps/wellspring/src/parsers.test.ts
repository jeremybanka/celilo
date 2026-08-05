/**
 * §3.8 — fixture-driven parser tests against output captured from a real
 * machine (see `test-fixtures/README.md` for what was sanitized and why).
 *
 * These parsers are the tool's largest correctness surface. A parser that
 * silently returns `[]` produces a diagnostic that confidently reports a
 * healthy network it never actually looked at, so every test here asserts on
 * *content*, never merely that parsing did not throw.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isAppManaged,
  isMulticast,
  isTunnelInterface,
  parseDnsServers,
  parseHandshakeAge,
  parseIpconfigSummary,
  parseNetstatRoutes,
  parseNetworkServiceOrder,
  parseScutilDns,
  parseScutilNcList,
  parseWgShow,
  physicalDefaultRoute,
  scopingDomains,
  tunnelDefaultRoutes,
} from './parsers';

const FIXTURES = join(import.meta.dir, '..', 'test-fixtures');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf-8');

describe('scutil --nc list', () => {
  const connections = parseScutilNcList(fixture('scutil-nc-list.txt'));

  test('parses every service, skipping the header', () => {
    expect(connections).toHaveLength(3);
    expect(connections.map((c) => c.name)).toEqual(['overlay-remote', 'MeshVPN', 'overlay-local']);
  });

  test('reports connection state, which is what the CLI can see for GUI tunnels', () => {
    expect(connections.map((c) => c.state)).toEqual(['Disconnected', 'Disconnected', 'Connected']);
  });

  test('identifies extension-managed tunnels — the blind-spot signal', () => {
    expect(connections.every(isAppManaged)).toBe(true);
    expect(connections[2]?.type).toBe('VPN (com.wireguard.macos)');
  });

  test('every service in the fixture is enabled', () => {
    expect(connections.every((c) => c.enabled)).toBe(true);
  });

  test('empty output is not a crash', () => {
    expect(parseScutilNcList('')).toEqual([]);
  });
});

describe('scutil --dns', () => {
  const dns = parseScutilDns(fixture('scutil-dns.txt'));

  test('separates the default resolver set from the scoped one', () => {
    expect(dns.resolvers).toHaveLength(5);
    expect(dns.scoped).toHaveLength(2);
  });

  test('the overlay-supplied resolver outranks the configured one', () => {
    const overlay = dns.resolvers[0];
    const configured = dns.resolvers[1];
    expect(overlay?.nameservers).toEqual(['203.0.113.13']);
    expect(overlay?.order).toBe(104000);
    expect(overlay?.ifName).toBe('utun4');
    expect(overlay?.flags).toContain('Supplemental');
    expect(configured?.nameservers).toEqual(['192.0.2.151']);
    expect(configured?.order).toBe(200000);
    // Lower order wins, so the overlay answers first.
    expect((overlay?.order ?? 0) < (configured?.order ?? 0)).toBe(true);
  });

  test('the supplemental resolver that outranks is UNSCOPED — it answers everything', () => {
    expect(scopingDomains(dns.resolvers[0] as never)).toEqual([]);
  });

  test('parses `search domain[n]` in the scoped section', () => {
    // This line is the one a tighter key regex silently drops, taking the
    // resolver's claimed domains with it.
    const scopedOverlay = dns.scoped[1];
    expect(scopedOverlay?.searchDomains).toEqual(['overlay.example']);
    expect(scopingDomains(scopedOverlay as never)).toEqual(['overlay.example']);
    expect(scopedOverlay?.ifName).toBe('utun4');
  });

  test('marks multicast resolvers so they are not probed as unicast', () => {
    const mdns = dns.resolvers.filter(isMulticast);
    expect(mdns).toHaveLength(3);
    expect(mdns.map((r) => r.domain)).toEqual(['local', '254.169.in-addr.arpa', '8.e.f.ip6.arpa']);
    expect(mdns.every((r) => r.nameservers.length === 0)).toBe(true);
    expect(mdns[0]?.timeoutSec).toBe(5);
  });

  test('empty output is not a crash', () => {
    expect(parseScutilDns('')).toEqual({ resolvers: [], scoped: [] });
  });
});

describe('ipconfig getsummary', () => {
  const summary = parseIpconfigSummary(fixture('ipconfig-getsummary-en0.txt'));

  test('extracts the DHCP-offered resolvers — the other half of the highest-value check', () => {
    expect(summary.dhcpNameservers).toEqual(['192.0.2.1', '198.51.100.65']);
  });

  test('extracts the offered router and the lease state', () => {
    expect(summary.dhcpRouters).toEqual(['192.0.2.1']);
    expect(summary.leaseState).toBe('BOUND');
  });

  test('reads SSID, and treats an OS-redacted BSSID as absent rather than as data', () => {
    expect(summary.ssid).toBe('example-ssid');
    expect(summary.bssid).toBeUndefined();
  });

  test('empty output yields no offer, not an empty offer that looks like agreement', () => {
    expect(parseIpconfigSummary('').dhcpNameservers).toEqual([]);
  });
});

describe('netstat -rn', () => {
  const routes = parseNetstatRoutes(fixture('netstat-rn.txt'));

  test('parses only the IPv4 Internet section', () => {
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.some((r) => r.gateway.includes('::'))).toBe(false);
  });

  test('finds the overlay full-tunnel claim', () => {
    const claims = tunnelDefaultRoutes(routes);
    expect(claims).toHaveLength(1);
    expect(claims[0]?.netif).toBe('utun4');
  });

  test('finds the physical default route underneath the overlay', () => {
    const physical = physicalDefaultRoute(routes);
    expect(physical?.netif).toBe('en0');
    expect(physical?.gateway).toBe('192.0.2.1');
  });

  test('classifies tunnel interfaces', () => {
    expect(isTunnelInterface('utun4')).toBe(true);
    expect(isTunnelInterface('ipsec0')).toBe(true);
    expect(isTunnelInterface('en0')).toBe(false);
    expect(isTunnelInterface('bridge0')).toBe(false);
  });

  test('empty output is not a crash', () => {
    expect(parseNetstatRoutes('')).toEqual([]);
  });
});

describe('wg show', () => {
  test('THE BLIND SPOT — empty output parses to no interfaces, never to health', () => {
    // On the machine these fixtures came from, `wg show` exits 0 with no output
    // for every tunnel, because they are GUI-managed Network Extension configs.
    expect(parseWgShow(fixture('wg-show-empty.txt'))).toEqual([]);
  });

  const interfaces = parseWgShow(fixture('wg-show.txt'));

  test('parses the interface and its peers', () => {
    expect(interfaces).toHaveLength(1);
    expect(interfaces[0]?.name).toBe('utun4');
    expect(interfaces[0]?.listenPort).toBe(63668);
    expect(interfaces[0]?.peers).toHaveLength(1);
  });

  test('parses handshake age and byte counters — the signals the GUI withholds', () => {
    const peer = interfaces[0]?.peers[0];
    expect(peer?.latestHandshakeSec).toBe(34);
    expect(peer?.transferRx).toBe('68.46 KiB');
    expect(peer?.transferTx).toBe('46.54 KiB');
  });

  test('a STALE handshake parses — the case the fault depends on', () => {
    const stale = parseWgShow(fixture('wg-show-stale.txt'));
    expect(stale[0]?.peers[0]?.latestHandshakeSec).toBe(4 * 3600 + 6 * 60 + 31);
    expect(stale[0]?.peers[0]?.transferRx).toBe('0 B');
  });

  test('parses endpoint and allowed IPs', () => {
    const peer = interfaces[0]?.peers[0];
    expect(peer?.endpoint).toBe('192.0.2.254:51820');
    expect(peer?.allowedIps).toHaveLength(5);
    expect(peer?.allowedIps[0]).toBe('203.0.113.0/24');
  });

  test('handshake durations', () => {
    expect(parseHandshakeAge('1 minute, 12 seconds ago')).toBe(72);
    expect(parseHandshakeAge('3 days, 1 hour ago')).toBe(3 * 86400 + 3600);
    expect(parseHandshakeAge('now')).toBeUndefined();
  });
});

describe('networksetup', () => {
  const services = parseNetworkServiceOrder(fixture('networksetup-serviceorder.txt'));

  test('maps service names to BSD devices', () => {
    expect(services).toHaveLength(6);
    expect(services.find((s) => s.name === 'Wi-Fi')?.device).toBe('en0');
    expect(services.find((s) => s.name === 'USB-C LAN')?.device).toBe('en7');
  });

  test('extension-managed VPN services have no device', () => {
    expect(services.find((s) => s.name === 'overlay-local')?.device).toBe('');
    expect(services.find((s) => s.name === 'overlay-local')?.hardwarePort).toBe(
      'com.wireguard.macos',
    );
  });

  test('configured resolvers parse, one per line', () => {
    expect(parseDnsServers('192.0.2.151\n')).toEqual(['192.0.2.151']);
    expect(parseDnsServers('192.0.2.151\n198.51.100.65\n')).toEqual([
      '192.0.2.151',
      '198.51.100.65',
    ]);
  });

  test('"no DNS servers set" means DHCP, which is the absence of an override', () => {
    expect(parseDnsServers("There aren't any DNS Servers set on Wi-Fi.\n")).toEqual([]);
  });
});
