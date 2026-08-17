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
