import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import {
  buildDdnsUpdateUrl,
  createNamecheapRegistrar,
  parseDdnsResponse,
} from './register-host';

describe('parseDdnsResponse', () => {
  test('parses success response', () => {
    const xml = '<interface-response><ErrCount>0</ErrCount><IP>203.0.113.5</IP></interface-response>';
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

  test('includes ip param only when provided', () => {
    const url = buildDdnsUpdateUrl({
      endpoint: 'https://ddns.example.com/update',
      host: 'www',
      domain: 'x.com',
      password: 'p',
      ip: '1.2.3.4',
    });
    expect(new URL(url).searchParams.get('ip')).toBe('1.2.3.4');
  });
});

describe('createNamecheapRegistrar.registerHost', () => {
  test('fails fast when host/domain/password is missing', async () => {
    const { fetch } = createMockFetcher([]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domain: 'iamtheinternet.org',
      password: '',
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ host: 'www' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('password=[missing]');
  });

  test('success returns registered_ip from Namecheap response', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>203.0.113.7</IP></response>',
      },
    ]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domain: 'iamtheinternet.org',
      password: 'pw',
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ host: 'www', ip: '203.0.113.7' });
    expect(result.success).toBe(true);
    expect(result.outputs.registered_ip).toBe('203.0.113.7');
    expect(calls[0].url).toContain('host=www');
    expect(calls[0].url).toContain('ip=203.0.113.7');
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
      domain: 'iamtheinternet.org',
      password: 'pw',
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ host: 'www' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Dynamic DNS');
    expect(result.error).toContain('Advanced DNS');
    expect(result.error).toContain('127.0.0.1');
  });

  test('falls back to auto-detected IP when ip param not provided', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>198.51.100.2</IP></response>',
      },
    ]);
    const cap = createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: 'https://ddns.test/update',
      domain: 'iamtheinternet.org',
      password: 'pw',
      logger: createSilentLogger(),
    });

    const result = await cap.registerHost({ host: 'api' });
    expect(result.success).toBe(true);
    expect(calls[0].url).not.toContain('ip=');
  });
});
