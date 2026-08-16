import { describe, expect, test } from 'bun:test';
import type { PrivateWebCapability } from './private-web';
import { validateRegisterPrivateProxyRequest } from './private-web';
import type { PublicWebCapability } from './public-web';

describe('validateRegisterPrivateProxyRequest', () => {
  const valid = { path: '/vpn', targetHost: '10.0.20.30', targetPort: 8080 };

  test('accepts a well-formed registration', () => {
    expect(validateRegisterPrivateProxyRequest(valid)).toEqual({ valid: true, errors: [] });
  });

  /**
   * The rejection worth having. A private ingress and its backend are ordinarily
   * different hosts, so a loopback target resolves on the PROXY — the route then
   * serves the proxy's own port or nothing at all, and the deploy reports
   * success either way. It is the value a developer reaches for while testing
   * locally and the one that fails silently once deployed.
   */
  test('rejects a loopback target, and says why it is wrong rather than that it is', () => {
    for (const targetHost of ['localhost', '127.0.0.1', '127.1.2.3']) {
      const result = validateRegisterPrivateProxyRequest({ ...valid, targetHost });
      expect(result.valid).toBe(false);
      expect(result.errors.join(' ')).toContain('resolves on the proxy');
    }
  });

  test('rejects a malformed path', () => {
    expect(validateRegisterPrivateProxyRequest({ ...valid, path: 'vpn' }).errors).toContain(
      'path must start with /',
    );
    expect(validateRegisterPrivateProxyRequest({ ...valid, path: '/vpn/' }).errors).toContain(
      'path must not have a trailing slash',
    );
    expect(validateRegisterPrivateProxyRequest({ ...valid, path: '//vpn' }).errors).toContain(
      'path must not contain double slashes',
    );
    expect(validateRegisterPrivateProxyRequest({ ...valid, path: '' }).errors).toContain(
      'path is required',
    );
  });

  test('accepts the root path — a private ingress has no CMS to collide with', () => {
    // Deliberately unlike `external_web`, which refuses "/" because the docroot
    // holds the host's own site. Nothing else is served here.
    expect(validateRegisterPrivateProxyRequest({ ...valid, path: '/' }).valid).toBe(true);
  });

  test('rejects a port that is not a port', () => {
    for (const targetPort of [0, -1, 70000, 1.5]) {
      expect(validateRegisterPrivateProxyRequest({ ...valid, targetPort }).valid).toBe(false);
    }
    expect(
      validateRegisterPrivateProxyRequest({
        ...valid,
        targetPort: undefined as unknown as number,
      }).errors,
    ).toContain('targetPort is required');
  });

  test('reports every problem at once, not just the first', () => {
    const result = validateRegisterPrivateProxyRequest({
      path: 'nope',
      targetHost: 'localhost',
      targetPort: 0,
    });
    expect(result.errors).toHaveLength(3);
  });
});

/**
 * design D10 / task 5.1 — the reason the request types are `public_web`'s own
 * rather than a parallel set. A consumer that does not care which ingress it
 * gets writes `private_web ?? public_web` and calls through the union; if the
 * two drifted apart, that stops compiling and every such consumer has to grow a
 * branch.
 *
 * This is a TYPE-level assertion: it fails at `bun run check:typecheck`, which
 * is where the drift would actually be introduced.
 */
describe('a consumer can target either ingress', () => {
  test('the shared call site type-checks against the union', () => {
    const call = async (web: PrivateWebCapability | PublicWebCapability) => {
      await web.publishStaticSite({ path: '/vpn', sourceDir: '/tmp/dist' });
      await web.registerReverseProxy({ path: '/api', targetHost: '10.0.20.30', targetPort: 8080 });
      return web.defaultHostname;
    };
    expect(typeof call).toBe('function');
  });
});
