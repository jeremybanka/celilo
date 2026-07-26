import { describe, expect, test } from 'bun:test';
import { generateCaddyfile, isHostnameInAnyDomain } from './public-web';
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

  test('does NOT emit a `:2019` server block', () => {
    // Caddy's admin endpoint listens on localhost:2019 by default and
    // only accepts localhost-origin requests. Adding a `:2019 { ... }`
    // server block creates a second listener on the same port via
    // SO_REUSEPORT, racing with the admin handler — POSTs to /load
    // start landing on the empty server and silently no-op'ing reloads
    // (caused our long e2e ACME-timeout chase). The default admin
    // endpoint is what we want; emitting an explicit server block on
    // 2019 is actively harmful.
    const out = generateCaddyfile([], {
      hostnames: ['www.example.com'],
      email: 'admin@example.com',
    });
    expect(out).not.toContain(':2019 {');
    expect(out).not.toContain('bind 127.0.0.1');
  });

  test('renders a global-options-only file when there are no hostnames', () => {
    // The post-last-route state. Must not throw — throwing left the previous
    // Caddyfile live, so a removed site kept serving.
    const out = generateCaddyfile([], { hostnames: [], email: 'a@b.c' });
    expect(out).toContain('email a@b.c');
    expect(out).not.toContain('{\n\n'); // no site blocks
    expect(out.trim()).toBe('{\n    email a@b.c\n}');
  });

  test('drops routes that have nowhere to be served', () => {
    // A route whose hostname isn't in the served set can't be rendered.
    // Silently dropping it is correct here: reconcile derives the served set
    // FROM the routes, so an empty set means there is nothing to serve.
    const orphan = makeRoute({ path: '/foo', hostname: '', slug: 'foo', type: 'static' });
    const out = generateCaddyfile([orphan], { hostnames: [], email: 'a@b.c' });
    expect(out).not.toContain('/srv/www/foo');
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

  test('static-site try_files probes directory index before SPA fallback', () => {
    // Regression guard: an Astro multi-page site (`format: 'directory'`)
    // produces `/docs/index.html`, `/modules/index.html`, etc. The
    // earlier-shipped fallback `try_files {path} /index.html` skipped
    // the directory-index probe, so `/docs` rendered the home page.
    // The fixed order tries the exact path, then `{path}/index.html`,
    // and only falls back to `/index.html` for SPA routes.
    const routes = [
      makeRoute({ path: '/', hostname: 'celilo.computer', slug: 'website', type: 'static' }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['celilo.computer'],
      email: 'admin@example.com',
    });
    expect(out).toContain('try_files {path} {path}/index.html /index.html');
  });

  test('static-site subpath also probes directory index', () => {
    const routes = [
      makeRoute({
        path: '/admin',
        hostname: 'celilo.computer',
        slug: 'admin-site',
        type: 'static',
      }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['celilo.computer'],
      email: 'admin@example.com',
    });
    expect(out).toContain('handle_path /admin/*');
    expect(out).toContain('try_files {path} {path}/index.html /index.html');
  });

  test('static-site sets Cache-Control: no-cache for index.html, immutable for /assets (ISS-0102)', () => {
    // Without this, caddy serves index.html with only ETag/Last-Modified, so
    // browsers heuristically cache it and serve a STALE index pointing at old
    // chunk hashes after a rebuild → the SPA throws "Importing a module script
    // failed". Hashed /assets/* are safe to cache forever (immutable).
    const routes = [
      makeRoute({ path: '/', hostname: 'www.example.com', slug: 'lunacycle', type: 'static' }),
    ];
    const out = generateCaddyfile(routes, {
      hostnames: ['www.example.com'],
      email: 'admin@example.com',
    });
    expect(out).toContain('@assets path /assets/*');
    expect(out).toContain('@html not path /assets/*');
    expect(out).toContain('header @assets Cache-Control "public, max-age=31536000, immutable"');
    expect(out).toContain('header @html Cache-Control "no-cache"');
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

describe('isHostnameInAnyDomain', () => {
  test('apex match', () => {
    expect(isHostnameInAnyDomain('iamtheinternet.org', ['iamtheinternet.org'])).toBe(true);
  });

  test('subdomain under a managed zone', () => {
    expect(isHostnameInAnyDomain('www.iamtheinternet.org', ['iamtheinternet.org'])).toBe(true);
  });

  test('deep subdomain under a managed zone', () => {
    expect(isHostnameInAnyDomain('a.b.iamtheinternet.org', ['iamtheinternet.org'])).toBe(true);
  });

  test('different zone is not managed', () => {
    expect(isHostnameInAnyDomain('celilo.computer', ['iamtheinternet.org'])).toBe(false);
  });

  test('does not match by partial label (.org vs eorg)', () => {
    // "anothereorg" should not match zone "eorg" — only label-aligned suffixes count.
    expect(isHostnameInAnyDomain('anothereorg', ['eorg'])).toBe(false);
  });

  test('matches against any zone in the list', () => {
    expect(
      isHostnameInAnyDomain('foo.celilo.computer', ['iamtheinternet.org', 'celilo.computer']),
    ).toBe(true);
  });

  test('empty zones list returns false', () => {
    expect(isHostnameInAnyDomain('iamtheinternet.org', [])).toBe(false);
  });
});
