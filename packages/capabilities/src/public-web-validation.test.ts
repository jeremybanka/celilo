/**
 * Tests for the public-web request validators.
 *
 * These validators run on every public-web call and are the framework's
 * defence against typo'd / stale field names. TypeScript's structural
 * typing accepts excess keys at runtime once a request crosses any
 * indirection (helper builder, spread, cross-package call), so a typo
 * like `customDomain: domain` slips through and gets silently ignored —
 * the route then lands on `hostnames[0]` instead of the intended apex.
 *
 * The validators reject unknown fields explicitly so the call fails
 * loudly with a useful error rather than producing wrong behaviour.
 */

import { describe, expect, test } from 'bun:test';
import {
  validatePublishStaticSiteRequest,
  validateRegisterReverseProxyRequest,
} from './public-web';

describe('validateRegisterReverseProxyRequest', () => {
  test('accepts a valid request', () => {
    const result = validateRegisterReverseProxyRequest({
      path: '/registry',
      targetHost: '10.0.20.50',
      targetPort: 3000,
      hostname: 'iamtheinternet.org',
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test('rejects unknown fields (e.g. typo customDomain instead of hostname)', () => {
    // Real bug from celilo-registry's setup.ts: passed `customDomain`
    // (no such field) instead of `hostname`. Excess-property check
    // didn't fire because the request crossed into a helper, so the
    // typo was silently dropped and the route landed on the wrong
    // hostname. Validator should now refuse the call up front.
    const result = validateRegisterReverseProxyRequest({
      path: '/registry',
      targetHost: '10.0.20.50',
      targetPort: 3000,
      customDomain: 'iamtheinternet.org',
    } as unknown as Parameters<typeof validateRegisterReverseProxyRequest>[0]);
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('customDomain');
    expect(result.errors.join(' ')).toContain('Valid fields');
  });

  test('lists multiple unknown fields in a single error', () => {
    const result = validateRegisterReverseProxyRequest({
      path: '/x',
      targetHost: 'h',
      targetPort: 80,
      customDomain: 'a',
      subdomain: 'b',
    } as unknown as Parameters<typeof validateRegisterReverseProxyRequest>[0]);
    expect(result.valid).toBe(false);
    const message = result.errors.join(' ');
    expect(message).toContain('customDomain');
    expect(message).toContain('subdomain');
  });

  test('still flags missing required fields when no unknown fields are present', () => {
    const result = validateRegisterReverseProxyRequest({
      path: '/x',
    } as unknown as Parameters<typeof validateRegisterReverseProxyRequest>[0]);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('targetHost'))).toBe(true);
    expect(result.errors.some((e) => e.includes('targetPort'))).toBe(true);
  });
});

describe('validatePublishStaticSiteRequest', () => {
  test('accepts a valid request', () => {
    const result = validatePublishStaticSiteRequest({
      path: '/',
      sourceDir: '/tmp/site',
      hostname: 'iamtheinternet.org',
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test('accepts the optional clientConfig field', () => {
    const result = validatePublishStaticSiteRequest({
      path: '/',
      sourceDir: '/tmp/site',
      clientConfig: { API: 'https://api.example.com' },
    });
    expect(result.valid).toBe(true);
  });

  test('rejects unknown fields (customDomain typo)', () => {
    const result = validatePublishStaticSiteRequest({
      path: '/',
      sourceDir: '/tmp/site',
      customDomain: 'celilo.computer',
    } as unknown as Parameters<typeof validatePublishStaticSiteRequest>[0]);
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('customDomain');
  });

  test('still flags missing sourceDir', () => {
    const result = validatePublishStaticSiteRequest({
      path: '/',
    } as unknown as Parameters<typeof validatePublishStaticSiteRequest>[0]);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('sourceDir'))).toBe(true);
  });
});
