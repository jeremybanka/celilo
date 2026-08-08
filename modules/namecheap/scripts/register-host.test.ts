import { describe, expect, test } from 'bun:test';
import {
  createMockFetcher,
  createSilentLogger,
  isMissingProviderInputError,
} from '@celilo/capabilities';
import { buildDdnsUpdateUrl, parseDdnsPasswords, parseDdnsResponse, splitFqdn } from './ddns-core';
import { createNamecheapRegistrar } from './register-host';

describe('parseDdnsResponse', () => {
  test('parses success response', () => {
    const xml =
      '<interface-response><ErrCount>0</ErrCount><IP>203.0.113.5</IP></interface-response>';
    expect(parseDdnsResponse(xml)).toEqual({ errCount: 0, ip: '203.0.113.5', errors: [] });
  });

  test('parses error response with multiple Err entries', () => {
    const xml = `<interface-response>
      <ErrCount>2</ErrCount>
      <Err1>Passwords do not match</Err1>
      <Err2>A record not found</Err2>
    </interface-response>`;
    const parsed = parseDdnsResponse(xml);

    expect(parsed.errCount).toBe(2);
    expect(parsed.errors).toEqual(['Passwords do not match', 'A record not found']);
  });

  test('returns -1 errCount when tag is missing (malformed response)', () => {
    expect(parseDdnsResponse('<broken>').errCount).toBe(-1);
  });
});

describe('buildDdnsUpdateUrl', () => {
  test('includes host, domain, password as query params', () => {
    const url = buildDdnsUpdateUrl({
      endpoint: 'https://ddns.example.com/update',
      host: 'www',
      domain: 'iamtheinternet.org',
      password: 'secret',
    });

    const u = new URL(url);
    expect(u.searchParams.get('host')).toBe('www');
    expect(u.searchParams.get('domain')).toBe('iamtheinternet.org');
    expect(u.searchParams.get('password')).toBe('secret');
    expect(u.searchParams.has('ip')).toBe(false);
  });

  test('never carries an address, whatever the caller wanted', () => {
    // The URL builder is the last place an address could enter the wire.
    // celilo#626 is what one does once it is in the ledger and replayed.
    const url = buildDdnsUpdateUrl({
      endpoint: 'https://ddns.example.com/update',
      host: 'www',
      domain: 'x.com',
      password: 'p',
    });
    expect(new URL(url).searchParams.has('ip')).toBe(false);
  });
});

describe('splitFqdn', () => {
  const domains = ['iamtheinternet.org', 'celilo.computer'];

  test('apex FQDN becomes host=@', () => {
    expect(splitFqdn('iamtheinternet.org', domains)).toEqual({
      host: '@',
      domain: 'iamtheinternet.org',
    });
  });

  test('sub-domain strips the parent', () => {
    expect(splitFqdn('www.iamtheinternet.org', domains)).toEqual({
      host: 'www',
      domain: 'iamtheinternet.org',
    });
  });

  test('multi-label sub-domain keeps internal labels intact', () => {
    expect(splitFqdn('a.b.iamtheinternet.org', domains)).toEqual({
      host: 'a.b',
      domain: 'iamtheinternet.org',
    });
  });

  test('FQDN under second-listed domain resolves correctly', () => {
    expect(splitFqdn('www.celilo.computer', domains)).toEqual({
      host: 'www',
      domain: 'celilo.computer',
    });
  });

  test('returns null when FQDN does not match any domain', () => {
    expect(splitFqdn('nope.example.com', domains)).toBeNull();
  });
});

describe('parseDdnsPasswords', () => {
  test('parses a domain → password JSON map', () => {
    expect(parseDdnsPasswords('{"a.com":"x","b.org":"y"}')).toEqual({
      'a.com': 'x',
      'b.org': 'y',
    });
  });

  test('returns empty map for empty / undefined input', () => {
    expect(parseDdnsPasswords(undefined)).toEqual({});
    expect(parseDdnsPasswords('')).toEqual({});
  });

  test('returns empty map for malformed JSON', () => {
    expect(parseDdnsPasswords('not-json')).toEqual({});
  });

  test('drops non-string values', () => {
    expect(parseDdnsPasswords('{"a":"x","b":42,"c":null}')).toEqual({ a: 'x' });
  });
});

describe('createNamecheapRegistrar.registerHost', () => {
  const TWO_DOMAINS = ['iamtheinternet.org', 'celilo.computer'];
  const PASSWORDS = {
    'iamtheinternet.org': 'pw1',
    'celilo.computer': 'pw2',
  };

  test('fails fast when fqdn is missing', async () => {
    const { fetch } = createMockFetcher([]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: PASSWORDS,
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ fqdn: '' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('fqdn');
  });

  test('FQDN under domains[0] uses the matching password', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>203.0.113.7</IP></response>',
      },
    ]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: PASSWORDS,
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ fqdn: 'www.iamtheinternet.org' });
    expect(result.success).toBe(true);
    // The address in the result is the one the REGISTRAR detected and reports
    // back; nothing stores it, and nothing asked for it.
    expect(result.outputs.registered_ip).toBe('203.0.113.7');
    expect(calls[0].url).toContain('host=www');
    expect(calls[0].url).toContain('domain=iamtheinternet.org');
    expect(calls[0].url).toContain('password=pw1');
    expect(calls[0].url).not.toContain('ip=');
  });

  test('FQDN under domains[1] uses the per-domain password', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>198.51.100.9</IP></response>',
      },
    ]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: PASSWORDS,
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ fqdn: 'www.celilo.computer' });
    expect(result.success).toBe(true);
    expect(calls[0].url).toContain('domain=celilo.computer');
    expect(calls[0].url).toContain('password=pw2');
  });

  test('apex FQDN sends host=@', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>203.0.113.7</IP></response>',
      },
    ]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: PASSWORDS,
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ fqdn: 'celilo.computer' });
    expect(result.success).toBe(true);
    // URL.searchParams encodes "@" as "%40".
    expect(calls[0].url).toContain('host=%40');
    expect(calls[0].url).toContain('domain=celilo.computer');
  });

  // #648. The DDNS password belongs to the ZONE, and this value becomes the
  // key it is stored under. Keying it by the FQDN stored the password for
  // `sub.example.org` under `sub.example.org`, which then matched itself
  // exactly and sent `host=@&domain=sub.example.org` on every subsequent call
  // — failing loudly and never self-correcting, because re-running re-fired
  // the same ensure and wrote the same wrong key. Apex-first registration hid
  // it until claiming companion names made subdomain-first routine.
  test('an unmanaged FQDN asks the ensure for its REGISTRABLE DOMAIN, not the FQDN', async () => {
    const { fetch } = createMockFetcher([]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: PASSWORDS,
      logger: createSilentLogger(),
    });

    try {
      await cap.registerHost({ fqdn: 'rogue.example.net' });
      throw new Error('expected throw');
    } catch (err) {
      expect(isMissingProviderInputError(err)).toBe(true);
      const e = err as { providerModuleId: string; ensureId: string; value: string };
      expect(e.providerModuleId).toBe('namecheap');
      expect(e.ensureId).toBe('managed_domain');
      expect(e.value).toBe('example.net');
    }
  });

  test('a multi-label TLD keys on the real registrable domain, not the last two labels', async () => {
    const { fetch } = createMockFetcher([]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: PASSWORDS,
      logger: createSilentLogger(),
    });

    try {
      await cap.registerHost({ fqdn: 'shop.example.co.uk' });
      throw new Error('expected throw');
    } catch (err) {
      const e = err as { value: string };
      // Not `co.uk` — the derivation is public-suffix-backed, which is the
      // whole reason celilo already ships `registrableDomain`.
      expect(e.value).toBe('example.co.uk');
    }
  });

  test('domain in list but missing password throws MissingProviderInputError with the domain', async () => {
    const { fetch } = createMockFetcher([]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: { 'iamtheinternet.org': 'pw1' }, // celilo.computer password missing
      logger: createSilentLogger(),
    });

    try {
      await cap.registerHost({ fqdn: 'www.celilo.computer' });
      throw new Error('expected throw');
    } catch (err) {
      expect(isMissingProviderInputError(err)).toBe(true);
      const e = err as { providerModuleId: string; ensureId: string; value: string };
      expect(e.providerModuleId).toBe('namecheap');
      expect(e.ensureId).toBe('managed_domain');
      expect(e.value).toBe('celilo.computer');
    }
  });

  test('surfaces remediation hint when A record not found', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>1</ErrCount><Err1>A record not found</Err1></response>',
      },
    ]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: PASSWORDS,
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ fqdn: 'www.iamtheinternet.org' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Dynamic DNS');
    expect(result.error).toContain('Advanced DNS');
    expect(result.error).toContain('127.0.0.1');
  });

  test('the published address is always the registrar-detected source IP', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>198.51.100.2</IP></response>',
      },
    ]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domains: TWO_DOMAINS,
      passwords: PASSWORDS,
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ fqdn: 'api.iamtheinternet.org' });
    expect(result.success).toBe(true);
    expect(calls[0].url).not.toContain('ip=');
  });
});
