import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import type { MockFetcher } from '@celilo/capabilities';
import { type RegistrationRow, refreshRegistrations } from './refresh-registrations';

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

  /**
   * The inverted test. This used to read "re-sends every registration with its
   * stored ip" and it passed, faithfully pinning the behaviour that took five
   * public names dark for nine days (celilo#626): the ledger carried an address
   * from an older celilo, and the 15-minute refresh republished it forever,
   * reporting success each time.
   *
   * Now there is no address to carry and every assert re-derives it from the
   * update's own source address. If an `ip` parameter ever appears in one of
   * these URLs again, that is the whole defect back.
   */
  test('never sends an address — every re-assert is source-detected', async () => {
    const fetcher = createMockFetcher([{ match: 'ddns.example', body: OK_XML }]);
    const registrations: RegistrationRow[] = [{ fqdn: 'www.example.net' }, { fqdn: 'example.net' }];
    await refreshRegistrations(registrations, deps(fetcher));

    expect(fetcher.calls.length).toBe(2);
    const first = new URL(fetcher.calls[0].url);
    expect(first.searchParams.get('host')).toBe('www');
    expect(first.searchParams.get('domain')).toBe('example.net');
    const second = new URL(fetcher.calls[1].url);
    expect(second.searchParams.get('host')).toBe('@'); // apex registration
    for (const call of fetcher.calls) {
      expect(new URL(call.url).searchParams.has('ip')).toBe(false);
    }
  });

  test('any per-name failure makes the whole refresh throw with a summary', async () => {
    const fetcher = createMockFetcher([
      { match: 'host=www', body: OK_XML },
      { match: 'host=git', body: FAIL_XML },
    ]);
    const registrations: RegistrationRow[] = [
      { fqdn: 'www.example.net' },
      { fqdn: 'git.example.net' },
    ];
    await expect(refreshRegistrations(registrations, deps(fetcher))).rejects.toThrow(
      /1\/2 registration\(s\)[\s\S]*git\.example\.net.*Passwords do not match/,
    );
  });

  test('an unmanaged fqdn fails loudly instead of triggering an interview', async () => {
    const fetcher = createMockFetcher([]);
    const registrations: RegistrationRow[] = [{ fqdn: 'www.other-domain.org' }];
    await expect(refreshRegistrations(registrations, deps(fetcher))).rejects.toThrow(
      /no managed domain matches/,
    );
    expect(fetcher.calls.length).toBe(0);
  });
});
