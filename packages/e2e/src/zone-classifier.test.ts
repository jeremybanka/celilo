import { describe, expect, test } from 'bun:test';
import { classifyIp, inCidr, isPublicLeakSafe, isSegmentedZoneIp, parseIpv4 } from './zone-classifier';

describe('parseIpv4', () => {
  test('parses dotted-quad to unsigned 32-bit', () => {
    expect(parseIpv4('0.0.0.0')).toBe(0);
    expect(parseIpv4('255.255.255.255')).toBe(0xffffffff);
    // High first octet must not go negative (sign-bit overflow guard).
    expect(parseIpv4('192.168.0.253')).toBe(((192 << 24) | (168 << 16) | (0 << 8) | 253) >>> 0);
    expect(parseIpv4('192.168.0.253')).toBeGreaterThan(0);
  });
  test('rejects malformed / out-of-range', () => {
    expect(parseIpv4('not.an.ip')).toBeNull();
    expect(parseIpv4('999.1.1.1')).toBeNull();
    expect(parseIpv4('10.0.0')).toBeNull();
  });
});

describe('inCidr', () => {
  test('membership within /24', () => {
    expect(inCidr('10.0.10.5', '10.0.10.0/24')).toBe(true);
    expect(inCidr('10.0.10.255', '10.0.10.0/24')).toBe(true);
    expect(inCidr('10.0.11.1', '10.0.10.0/24')).toBe(false);
  });
  test('high-octet subnet (192.168) — no sign-bit bug', () => {
    expect(inCidr('192.168.0.253', '192.168.0.0/24')).toBe(true);
    expect(inCidr('192.168.1.1', '192.168.0.0/24')).toBe(false);
  });
});

describe('classifyIp', () => {
  test('managed zones (the segmented ones)', () => {
    expect(classifyIp('10.0.10.10')).toEqual({ kind: 'zone', zone: 'dmz' }); // caddy
    expect(classifyIp('10.0.20.30')).toEqual({ kind: 'zone', zone: 'app' }); // authentik
    expect(classifyIp('10.0.30.5')).toEqual({ kind: 'zone', zone: 'secure' });
  });
  test('internal zone (the LAN — natIp lives here)', () => {
    expect(classifyIp('192.168.0.253')).toEqual({ kind: 'zone', zone: 'internal' });
  });
  test('public: the CGNAT stand-in and real public space', () => {
    expect(classifyIp('100.100.0.100')).toEqual({ kind: 'public' }); // sim firewall external
    expect(classifyIp('8.8.8.8')).toEqual({ kind: 'public' });
    expect(classifyIp('71.36.115.155')).toEqual({ kind: 'public' }); // the prod DDNS target
  });
  test('reserved ranges (incl. the 0.0.0.0 sentinel cheat)', () => {
    expect(classifyIp('0.0.0.0').kind).toBe('reserved');
    expect(classifyIp('127.0.0.1').kind).toBe('reserved');
    expect(classifyIp('169.254.1.1').kind).toBe('reserved');
    expect(classifyIp('224.0.0.1').kind).toBe('reserved');
  });
  test('invalid input', () => {
    expect(classifyIp('nope').kind).toBe('invalid');
    expect(classifyIp('256.0.0.1').kind).toBe('invalid');
  });
});

describe('isSegmentedZoneIp', () => {
  test('dmz/app/secure are segmented; internal and public are not', () => {
    expect(isSegmentedZoneIp('10.0.10.10')).toBe(true); // caddy DMZ — the ISS-0101/0111 bug value
    expect(isSegmentedZoneIp('10.0.20.30')).toBe(true);
    expect(isSegmentedZoneIp('192.168.0.253')).toBe(false); // internal IS the LAN
    expect(isSegmentedZoneIp('100.100.0.100')).toBe(false); // public
  });
});

describe('isPublicLeakSafe (CLAUDE.md inviolable rule #1)', () => {
  test('only public addresses are leak-safe', () => {
    expect(isPublicLeakSafe('100.100.0.100')).toBe(true);
    expect(isPublicLeakSafe('8.8.8.8')).toBe(true);
    expect(isPublicLeakSafe('10.0.10.10')).toBe(false); // managed segmented zone
    expect(isPublicLeakSafe('192.168.0.253')).toBe(false); // internal/RFC-1918 must not leak
    expect(isPublicLeakSafe('0.0.0.0')).toBe(false); // reserved sentinel
  });

  test('the ISS-0101 scenario: a fronted name resolving to caddy DMZ IP is NOT leak-safe', () => {
    // www.<domain> from a LAN device must be the natIp (internal) or public, never
    // caddy's DMZ container IP. The doctor + e2e share this judgment.
    const wwwResolvedWrong = '10.0.10.10';
    expect(isSegmentedZoneIp(wwwResolvedWrong)).toBe(true);
    expect(classifyIp('192.168.0.253').kind).toBe('zone'); // the RIGHT answer (natIp, internal)
  });
});
