import { describe, expect, test } from 'bun:test';
import { generateCaddyfile } from './public-web';
import type { WebRoute } from './types';

function makeRoute(partial: Partial<WebRoute> & Pick<WebRoute, 'path' | 'hostname'>): WebRoute {
  const now = new Date();
  return {
    id: 1,
    slug: 'test',
    moduleId: 'test',
    type: 'reverse_proxy',
    targetHost: '10.0.0.1',
    targetPort: 80,
    websocket: false,
    contentHash: null,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

describe('generateCaddyfile', () => {
  test('emits one site block per configured hostname, in order', () => {
    const out = generateCaddyfile([], {
      hostnames: ['www.example.com', 'auth.example.com', 'celilo.computer'],
      email: 'admin@example.com',
    });
    const wwwIdx = out.indexOf('www.example.com {');
    const authIdx = out.indexOf('auth.example.com {');
    const celiloIdx = out.indexOf('celilo.computer {');
    expect(wwwIdx).toBeGreaterThan(-1);
    expect(authIdx).toBeGreaterThan(wwwIdx);
    expect(celiloIdx).toBeGreaterThan(authIdx);
  });

  test('hostname with no routes gets a default-handler site block', () => {
    const out = generateCaddyfile([], {
      hostnames: ['www.example.com'],
      email: 'admin@example.com',
    });
    expect(out).toContain('www.example.com {');
    expect(out).toContain('# Default handler');
    expect(out).toContain('respond "Caddy reverse proxy is running"');
  });

  test('routes are bucketed by hostname', () => {
    const routes = [
      makeRoute({ path: '/', hostname: 'auth.example.com', slug: 'auth', targetHost: '10.0.0.5' }),
      makeRoute({
        id: 2,
        path: '/',
        hostname: 'celilo.computer',
        slug: 'site',
        type: 'static',
      }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['www.example.com', 'auth.example.com', 'celilo.computer'],
      email: 'admin@example.com',
    });

    // Each hostname has its own block
    expect(out.match(/auth\.example\.com \{[^]*?reverse_proxy 10\.0\.0\.5/)).toBeTruthy();
    expect(out.match(/celilo\.computer \{[^]*?root \* \/srv\/www\/site/)).toBeTruthy();
    // www.example.com has no routes — gets the default handler
    expect(out.match(/www\.example\.com \{[^]*?# Default handler/)).toBeTruthy();
  });

  test('routes within a hostname are sorted longest-path-first', () => {
    const routes = [
      makeRoute({ id: 1, path: '/', hostname: 'www.example.com', slug: 'a' }),
      makeRoute({ id: 2, path: '/admin/api', hostname: 'www.example.com', slug: 'b' }),
      makeRoute({ id: 3, path: '/admin', hostname: 'www.example.com', slug: 'c' }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['www.example.com'],
      email: 'admin@example.com',
    });
    // Longest path first: /admin/api (b) before /admin (c) before / (a)
    const idxB = out.indexOf('# b ');
    const idxC = out.indexOf('# c ');
    const idxA = out.indexOf('# a ');
    expect(idxB).toBeGreaterThan(-1);
    expect(idxC).toBeGreaterThan(idxB);
    expect(idxA).toBeGreaterThan(idxC);
  });

  test('two routes share path "/" on different hostnames without conflict', () => {
    const routes = [
      makeRoute({ path: '/', hostname: 'auth.example.com', slug: 'authentik' }),
      makeRoute({ id: 2, path: '/', hostname: 'celilo.computer', slug: 'website', type: 'static' }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['auth.example.com', 'celilo.computer'],
      email: 'admin@example.com',
    });
    expect(out).toContain('auth.example.com {');
    expect(out).toContain('celilo.computer {');
    expect(out).toContain('# authentik reverse proxy');
    expect(out).toContain('# website static site');
  });

  test('admin API block always present', () => {
    const out = generateCaddyfile([], {
      hostnames: ['www.example.com'],
      email: 'admin@example.com',
    });
    expect(out).toContain(':2019 {');
    expect(out).toContain('bind 127.0.0.1');
  });

  test('throws on empty hostnames list', () => {
    expect(() =>
      generateCaddyfile([], { hostnames: [], email: 'a@b.c' }),
    ).toThrow(/at least one hostname/);
  });

  test('static-site root path uses handle (not handle_path)', () => {
    const routes = [
      makeRoute({ path: '/', hostname: 'celilo.computer', slug: 'website', type: 'static' }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['celilo.computer'],
      email: 'admin@example.com',
    });
    expect(out).toContain('handle {');
    expect(out).not.toContain('handle_path //*');
  });

  test('reverse-proxy nested subpath strips the prefix before forwarding', () => {
    // Prefix-strip kicks in when path has two or more segments
    // (e.g. /lunacycle/api → backend sees /api). Single-segment
    // subpaths (/lunacycle) just forward without rewrite.
    const routes = [
      makeRoute({ path: '/lunacycle/api', hostname: 'www.example.com', slug: 'luna' }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['www.example.com'],
      email: 'admin@example.com',
    });
    expect(out).toContain('handle_path /lunacycle/api/*');
    expect(out).toContain('rewrite *');
  });

  test('reverse-proxy single-segment subpath forwards without rewrite', () => {
    const routes = [
      makeRoute({ path: '/lunacycle', hostname: 'www.example.com', slug: 'luna' }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['www.example.com'],
      email: 'admin@example.com',
    });
    expect(out).toContain('handle /lunacycle/*');
    expect(out).toContain('handle /lunacycle {');
    expect(out).not.toContain('rewrite *');
  });
});
