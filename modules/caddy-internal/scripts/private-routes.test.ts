import { describe, expect, test } from 'bun:test';
import {
  type PrivateRoute,
  parseRoutes,
  removeRoutesOf,
  renderCaddyfile,
  requirePem,
  slugFor,
  upsertRoute,
} from './private-routes';

const route = (over: Partial<PrivateRoute> = {}): PrivateRoute => ({
  module_id: 'hello-private-foo',
  slug: 'hello-private-foo-foo',
  type: 'static',
  path: '/foo',
  hostname: 'vpn.iamtheinternet.org',
  ...over,
});

describe('renderCaddyfile', () => {
  test('every site block asks for an INTERNAL certificate and no ACME', () => {
    const out = renderCaddyfile([route()], ['vpn.iamtheinternet.org']);
    expect(out).toContain('tls internal');
    // The two settings that would drag ACME back in. Their absence is the
    // capability, so it is asserted rather than assumed.
    expect(out).not.toContain('acme_ca');
    expect(out).not.toContain('email ');
  });

  test('a hostname with no routes still answers', () => {
    const out = renderCaddyfile([], ['vpn.iamtheinternet.org']);
    expect(out).toContain('vpn.iamtheinternet.org {');
    expect(out).toContain('Caddy private ingress is running');
  });

  test('longer paths are matched first', () => {
    const out = renderCaddyfile(
      [
        route({ path: '/vpn', slug: 'a-vpn' }),
        route({
          path: '/vpn/api',
          slug: 'a-vpn-api',
          type: 'reverse_proxy',
          target_host: '10.226.20.5',
          target_port: 8080,
        }),
      ],
      ['vpn.iamtheinternet.org'],
    );
    expect(out.indexOf('/vpn/api')).toBeLessThan(out.indexOf('handle_path /vpn/*'));
  });

  /**
   * D6. This ingress routes, it does not authenticate, so a client-supplied
   * `X-Forwarded-User` must not survive the hop. `wireguard-manager` shipped
   * believing that header absolutely: anything able to reach this ingress could
   * have claimed to be anyone, which by that module's D9 is fleet-administrator
   * access. Asserted on BOTH proxy shapes because a route mounted at a subpath
   * renders two `reverse_proxy` blocks, and protecting only one of them is
   * protecting neither.
   */
  test('a proxied route strips a client-supplied X-Forwarded-User', () => {
    const out = renderCaddyfile(
      [
        route({
          path: '/',
          type: 'reverse_proxy',
          target_host: '10.226.20.15',
          target_port: 3000,
        }),
      ],
      ['vpn.iamtheinternet.org'],
    );
    expect(out).toContain('header_up -X-Forwarded-User');
  });

  test('a subpath route strips it on every block it renders', () => {
    const out = renderCaddyfile(
      [
        route({
          path: '/vpn',
          type: 'reverse_proxy',
          target_host: '10.226.20.15',
          target_port: 3000,
        }),
      ],
      ['vpn.iamtheinternet.org'],
    );
    // Two blocks — `handle_path /vpn/*` and `handle /vpn` — so two strips.
    expect(out.match(/reverse_proxy /g)).toHaveLength(2);
    expect(out.match(/header_up -X-Forwarded-User/g)).toHaveLength(2);
  });

  test('a route naming no hostname lands on the canonical default', () => {
    const out = renderCaddyfile(
      [route({ hostname: '' })],
      ['first.example.org', 'second.example.org'],
    );
    const firstBlock = out.slice(
      out.indexOf('first.example.org {'),
      out.indexOf('second.example.org {'),
    );
    expect(firstBlock).toContain('/foo');
  });
});

describe('route table', () => {
  test('re-registering the same (consumer, path) replaces rather than duplicates', () => {
    const first = upsertRoute([], route());
    const second = upsertRoute(first, route({ slug: 'changed' }));
    expect(second).toHaveLength(1);
    expect(second[0]?.slug).toBe('changed');
  });

  test('withdrawal removes only the calling module', () => {
    const table = [route(), route({ module_id: 'hello-private-bar', path: '/bar' })];
    const after = removeRoutesOf(table, 'hello-private-foo');
    expect(after.map((r) => r.module_id)).toEqual(['hello-private-bar']);
  });

  test('two consumers on the same path get different web roots', () => {
    expect(slugFor('a', '/vpn')).not.toBe(slugFor('b', '/vpn'));
  });

  test('a config value that is not a route list throws rather than rendering nothing', () => {
    // The failure this guards: a bad value silently parsing to `[]` renders an
    // empty Caddyfile over a working ingress, unserving every consumer.
    expect(() => parseRoutes('{"not":"an array"}')).toThrow(/expected an array/);
    expect(() => parseRoutes([{ path: '/x' }])).toThrow(/missing module_id/);
    expect(parseRoutes(undefined)).toEqual([]);
  });

  test('a stored JSON string parses the same as a parsed array', () => {
    expect(parseRoutes(JSON.stringify([route()]))).toEqual(parseRoutes([route()]));
  });
});

describe('requirePem', () => {
  test('passes a real certificate through', () => {
    const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
    expect(requirePem(`${pem}\n`)).toBe(`${pem}\n`);
  });

  test('refuses anything that is not PEM — a consumer hands this to people', () => {
    expect(() => requirePem('')).toThrow(/not PEM-encoded/);
    expect(() => requirePem('cat: no such file')).toThrow(/not PEM-encoded/);
  });
});
