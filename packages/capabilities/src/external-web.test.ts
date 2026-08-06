import { describe, expect, test } from 'bun:test';
import {
  type PublishExternalSiteRequest,
  validatePublishExternalSiteRequest,
} from './external-web';
import type { PublishStaticSiteRequest } from './public-web';

describe('validatePublishExternalSiteRequest', () => {
  test('accepts a subfolder route', () => {
    expect(validatePublishExternalSiteRequest({ path: '/nexus', sourceDir: '/build' })).toEqual({
      valid: true,
      errors: [],
    });
  });

  test('rejects the docroot root, naming the collision risk', () => {
    const r = validatePublishExternalSiteRequest({ path: '/', sourceDir: '/build' });
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toContain('collide');
  });

  test('rejects malformed paths and a missing sourceDir', () => {
    expect(validatePublishExternalSiteRequest({ path: 'nexus', sourceDir: '/b' }).valid).toBe(
      false,
    );
    expect(validatePublishExternalSiteRequest({ path: '/nexus/', sourceDir: '/b' }).valid).toBe(
      false,
    );
    expect(validatePublishExternalSiteRequest({ path: '/a//b', sourceDir: '/b' }).valid).toBe(
      false,
    );
    expect(validatePublishExternalSiteRequest({ path: '/nexus', sourceDir: '' }).valid).toBe(false);
  });
});

describe('signature parity with public_web', () => {
  // The whole point of external_web: `external_web ?? public_web` must accept
  // ONE object literal. If either request type drifts, this stops compiling.
  test('one request literal satisfies both capabilities', () => {
    const request = {
      path: '/nexus',
      sourceDir: '/build',
      hostname: 'example.com',
      spaFallback: true,
    };
    const asExternal: PublishExternalSiteRequest = request;
    const asPublic: PublishStaticSiteRequest = request;
    expect(asExternal.path).toBe(asPublic.path);
  });
});
