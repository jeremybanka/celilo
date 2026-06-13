import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import type { DnsRegistration, MockFetcher } from '@celilo/capabilities';
import { refreshRegistrations } from './refresh-registrations';

const OK_XML =
  '<interface-response><ErrCount>0</ErrCount><IP>203.0.113.5</IP></interface-response>';
const FAIL_XML =
  '<interface-response><ErrCount>1</ErrCount><Err1>Passwords do not match</Err1></interface-response>';

function deps(fetcher: MockFetcher) {
  return {
    fetchImpl: fetcher.fetch,
    endpoint: 'https://ddns.example/update',
    domains: ['example.net'],
    passwords: { 'example.net': 'secret' },
    logger: createSilentLogger(),
  };
}

describe('refreshRegistrations', () => {
  test('no registrations is a cheap no-op', async () => {
    const fetcher = createMockFetcher([]);
    await refreshRegistrations([], deps(fetcher));
    expect(fetcher.calls.length).toBe(0);
  });

  test('re-sends every registration with its stored ip', async () => {
    const fetcher = createMockFetcher([{ match: 'ddns.example', body: OK_XML }]);
    const registrations: DnsRegistration[] = [
      { fqdn: 'www.example.net', ip: '198.51.100.7' },
      { fqdn: 'example.net', ip: null },
    ];
    await refreshRegistrations(registrations, deps(fetcher));

    expect(fetcher.calls.length).toBe(2);
    const first = new URL(fetcher.calls[0].url);
    expect(first.searchParams.get('host')).toBe('www');
    expect(first.searchParams.get('domain')).toBe('example.net');
    expect(first.searchParams.get('ip')).toBe('198.51.100.7');
    // ip: null preserves source-IP auto-detection — no ip param at all.
    const second = new URL(fetcher.calls[1].url);
    expect(second.searchParams.get('host')).toBe('@'); // apex registration
    expect(second.searchParams.get('ip')).toBeNull();
  });

  test('any per-name failure makes the whole refresh throw with a summary', async () => {
    const fetcher = createMockFetcher([
      { match: 'host=www', body: OK_XML },
      { match: 'host=git', body: FAIL_XML },
    ]);
    const registrations: DnsRegistration[] = [
      { fqdn: 'www.example.net', ip: '198.51.100.7' },
      { fqdn: 'git.example.net', ip: '198.51.100.7' },
    ];
    await expect(refreshRegistrations(registrations, deps(fetcher))).rejects.toThrow(
      /1\/2 registration\(s\)[\s\S]*git\.lunacycle\.net.*Passwords do not match/,
    );
  });

  test('an unmanaged fqdn fails loudly instead of triggering an interview', async () => {
    const fetcher = createMockFetcher([]);
    const registrations: DnsRegistration[] = [{ fqdn: 'www.other-domain.org', ip: null }];
    await expect(refreshRegistrations(registrations, deps(fetcher))).rejects.toThrow(
      /no managed domain matches/,
    );
    expect(fetcher.calls.length).toBe(0);
  });
});
