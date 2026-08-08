/**
 * `www.<domain>` and `<domain>` are one name pair.
 *
 * Four apex domains this fleet serves had `www` pointing at Namecheap parking
 * placeholders — a decision nobody made rather than a bug. Declaring either
 * form now claims the other, with the asymmetry that keeps it safe: the name
 * the module declared is loud, the companion is best effort.
 *
 * Best effort is NOT silent, and that is what most of these tests are about.
 * Probing production Namecheap on 2026-08-06 showed its DDNS endpoint
 * returning `<ErrCount>0</ErrCount>` with the requested address echoed back for
 * a `www` update it does not apply — so a companion claim cannot be trusted to
 * report its own failure, and the framework has to keep watching the name.
 */

import { describe, expect, test } from 'bun:test';
import { companionHostname, createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import { isApexDomain, splitManagedDomains } from './ddns-core';
import { createNamecheapRegistrar } from './register-host';

const OK_XML =
  '<interface-response><ErrCount>0</ErrCount><IP>203.0.113.5</IP></interface-response>';
const NOT_FOUND_XML =
  '<interface-response><ErrCount>1</ErrCount><Err1>A record not found</Err1></interface-response>';

function registrar(fetchImpl: ReturnType<typeof createMockFetcher>['fetch']) {
  return createNamecheapRegistrar({
    fetchImpl,
    endpoint: 'https://ddns.test/update',
    domains: ['example.org'],
    passwords: { 'example.org': 'pw' },
    logger: createSilentLogger(),
  });
}

describe('companionHostname', () => {
  test('an apex claims its www', () => {
    expect(companionHostname('example.org')).toBe('www.example.org');
  });

  test('a www claims its apex', () => {
    expect(companionHostname('www.example.org')).toBe('example.org');
  });

  test('an ordinary subdomain has no companion', () => {
    // `www.git.example.org` is not a name anyone means, and claiming it would
    // put a permanent finding on every service subdomain.
    expect(companionHostname('git.example.org')).toBeNull();
  });

  test('multi-label TLDs pair correctly rather than by label count', () => {
    expect(companionHostname('example.co.uk')).toBe('www.example.co.uk');
    expect(companionHostname('www.example.co.uk')).toBe('example.co.uk');
  });
});

describe('managed-domain keys', () => {
  test('an apex is a valid password key', () => {
    expect(isApexDomain('example.org')).toBe(true);
    expect(isApexDomain('example.co.uk')).toBe(true);
  });

  // #648 recovery. A key written by the old ensure is not merely useless:
  // resolveDomain prefers the LONGEST suffix, so `www.example.org` shadows the
  // correct `example.org` and every registration in the zone goes out as
  // `host=@&domain=www.example.org`. Ignoring it lets the ensure re-fire with
  // the right key, so the operator never hand-edits the secret.
  test('a non-apex key left by the pre-#648 ensure is ignored, not honoured', () => {
    const { domains, ignored } = splitManagedDomains({
      'www.example.org': 'wrong',
      'example.org': 'right',
    });
    expect(domains).toEqual(['example.org']);
    expect(ignored).toEqual(['www.example.org']);
  });
});

describe('registerHost claims the companion', () => {
  test('registering an apex also asserts www, and reports which name that was', async () => {
    const { fetch, calls } = createMockFetcher([{ match: 'ddns.test', body: OK_XML }]);
    const result = await registrar(fetch).registerHost({ fqdn: 'example.org' });

    expect(result.success).toBe(true);
    expect(result.outputs.companion_fqdn).toBe('www.example.org');
    expect(calls.length).toBe(2);
    expect(calls[0].url).toContain('host=%40'); // the declared apex
    expect(calls[1].url).toContain('host=www'); // the companion
  });

  test('registering www also asserts the apex', async () => {
    const { fetch, calls } = createMockFetcher([{ match: 'ddns.test', body: OK_XML }]);
    const result = await registrar(fetch).registerHost({ fqdn: 'www.example.org' });

    expect(result.outputs.companion_fqdn).toBe('example.org');
    expect(calls[1].url).toContain('host=%40');
  });

  test('a companion that cannot be claimed does NOT fail the registration', async () => {
    const { fetch } = createMockFetcher([
      { match: 'host=%40', body: OK_XML },
      { match: 'host=www', body: NOT_FOUND_XML },
    ]);
    const result = await registrar(fetch).registerHost({ fqdn: 'example.org' });

    // The name the operator asked for is published; failing their deploy over
    // a name nobody requested would be punitive.
    expect(result.success).toBe(true);
    // …but it is still reported, so the ledger records it and the off-fleet
    // public_dns check keeps watching it. A companion dropped here is #626 in
    // miniature: publicly broken, locally invisible.
    expect(result.outputs.companion_fqdn).toBe('www.example.org');
  });

  test('a name with no companion claims nothing', async () => {
    const { fetch, calls } = createMockFetcher([{ match: 'ddns.test', body: OK_XML }]);
    const result = await registrar(fetch).registerHost({ fqdn: 'git.example.org' });

    expect(result.outputs.companion_fqdn).toBeUndefined();
    expect(calls.length).toBe(1);
  });

  test('neither the declared name nor its companion ever carries an address', async () => {
    const { fetch, calls } = createMockFetcher([{ match: 'ddns.test', body: OK_XML }]);
    await registrar(fetch).registerHost({ fqdn: 'example.org' });
    for (const call of calls) {
      expect(new URL(call.url).searchParams.has('ip')).toBe(false);
    }
  });
});
