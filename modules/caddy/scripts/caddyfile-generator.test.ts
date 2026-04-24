import { describe, expect, test } from 'bun:test';
import { generateCaddyfile, type CaddyfileConfig } from './caddyfile-generator';
import type { WebRoute } from '@celilo/capabilities';

const defaultConfig: CaddyfileConfig = {
  hostname: 'www',
  primaryDomain: 'iamtheinternet.org',
  email: 'admin@iamtheinternet.org',
};

function makeRoute(overrides: Partial<WebRoute> & { slug: string; path: string; type: 'static' | 'reverse_proxy' }): WebRoute {
  return {
    id: 1,
    slug: overrides.slug,
    moduleId: overrides.moduleId ?? 'test-module',
    type: overrides.type,
    path: overrides.path,
    targetHost: overrides.targetHost ?? null,
    targetPort: overrides.targetPort ?? null,
    subdomain: overrides.subdomain ?? null,
    customDomain: overrides.customDomain ?? null,
    websocket: overrides.websocket ?? false,
    contentHash: overrides.contentHash ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('generateCaddyfile', () => {
  test('generates default Caddyfile with no routes', () => {
    const result = generateCaddyfile([], defaultConfig);
    expect(result).toContain('email admin@iamtheinternet.org');
    expect(result).toContain('www.iamtheinternet.org {');
    expect(result).toContain('respond "Caddy reverse proxy is running"');
    expect(result).toContain(':2019 {');
    expect(result).toContain('bind 127.0.0.1');
  });

  test('generates static route block', () => {
    const routes = [
      makeRoute({ slug: 'lunacycle', type: 'static', path: '/lunacycle' }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    expect(result).toContain('handle_path /lunacycle/* {');
    expect(result).toContain('root * /srv/www/lunacycle');
    expect(result).toContain('file_server');
  });

  test('generates reverse_proxy route block with path stripping', () => {
    const routes = [
      makeRoute({
        slug: 'lunacycle',
        type: 'reverse_proxy',
        path: '/lunacycle/api',
        targetHost: '10.0.20.5',
        targetPort: 3000,
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    // Path /lunacycle/api has a prefix to strip (/lunacycle), so uses handle_path
    expect(result).toContain('handle_path /lunacycle/api/* {');
    expect(result).toContain('rewrite * /api{uri}');
    expect(result).toContain('reverse_proxy 10.0.20.5:3000');
  });

  test('generates reverse_proxy route block without path stripping', () => {
    const routes = [
      makeRoute({
        slug: 'lunacycle',
        type: 'reverse_proxy',
        path: '/api',
        targetHost: '10.0.20.5',
        targetPort: 3000,
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    // Path /api has no prefix to strip, so uses handle
    expect(result).toContain('handle /api/* {');
    expect(result).toContain('reverse_proxy 10.0.20.5:3000');
  });

  test('sorts routes by path length (longest first)', () => {
    const routes = [
      makeRoute({ id: 1, slug: 'lunacycle', type: 'static', path: '/lunacycle' }),
      makeRoute({
        id: 2,
        slug: 'lunacycle',
        type: 'reverse_proxy',
        path: '/lunacycle/api',
        targetHost: '10.0.20.5',
        targetPort: 3000,
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);

    // Longer path /lunacycle/api should appear before shorter /lunacycle static block
    const apiIndex = result.indexOf('handle_path /lunacycle/api/*');
    const staticIndex = result.indexOf('handle_path /lunacycle/*');
    expect(apiIndex).toBeLessThan(staticIndex);
  });

  test('handles multiple modules with different slugs', () => {
    const routes = [
      makeRoute({ slug: 'app-a', type: 'static', path: '/app-a' }),
      makeRoute({ slug: 'app-b', type: 'static', path: '/app-b', id: 2 }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    expect(result).toContain('/srv/www/app-a');
    expect(result).toContain('/srv/www/app-b');
  });
});

describe('generateCaddyfile — custom domain routes', () => {
  test('static site at root of custom domain uses catch-all handler', () => {
    const routes = [
      makeRoute({
        slug: 'celilo-website',
        type: 'static',
        path: '/',
        customDomain: 'celilo.computer',
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    expect(result).toContain('celilo.computer {');
    expect(result).toContain('handle {');
    expect(result).toContain('root * /srv/www/celilo-website');
    expect(result).toContain('file_server');
    // Primary domain block has no routes — celilo-website is in the celilo.computer block
    expect(result).toContain('www.iamtheinternet.org {\n\n    # Default handler');
  });

  test('reverse proxy at non-root path on custom domain', () => {
    const routes = [
      makeRoute({
        slug: 'celilo-registry',
        type: 'reverse_proxy',
        path: '/registry/api/v1',
        targetHost: '10.0.20.5',
        targetPort: 3000,
        customDomain: 'celilo.computer',
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    expect(result).toContain('celilo.computer {');
    expect(result).toContain('handle /registry/api/v1/* {');
    expect(result).toContain('reverse_proxy 10.0.20.5:3000');
  });

  test('multiple routes on same custom domain share one site block', () => {
    const routes = [
      makeRoute({
        slug: 'celilo-website',
        type: 'static',
        path: '/',
        customDomain: 'celilo.computer',
      }),
      makeRoute({
        id: 2,
        slug: 'celilo-registry',
        type: 'reverse_proxy',
        path: '/registry/api/v1',
        targetHost: '10.0.20.5',
        targetPort: 3000,
        customDomain: 'celilo.computer',
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    // Only one celilo.computer site block
    expect(result.match(/^celilo\.computer \{/gm)?.length).toBe(1);
    expect(result).toContain('handle /registry/api/v1/* {');
    expect(result).toContain('handle {');
    expect(result).toContain('root * /srv/www/celilo-website');
  });

  test('custom domain routes do not appear in primary domain block', () => {
    const routes = [
      makeRoute({ slug: 'lunacycle', type: 'static', path: '/lunacycle' }),
      makeRoute({
        id: 2,
        slug: 'celilo-website',
        type: 'static',
        path: '/',
        customDomain: 'celilo.computer',
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    const primaryBlock = result.split('celilo.computer')[0];
    expect(primaryBlock).toContain('/srv/www/lunacycle');
    expect(primaryBlock).not.toContain('/srv/www/celilo-website');
  });

  test('multiple distinct custom domains each get their own site block', () => {
    const routes = [
      makeRoute({
        slug: 'site-a',
        type: 'static',
        path: '/',
        customDomain: 'alpha.example.com',
      }),
      makeRoute({
        id: 2,
        slug: 'site-b',
        type: 'static',
        path: '/',
        customDomain: 'beta.example.com',
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    expect(result).toContain('alpha.example.com {');
    expect(result).toContain('beta.example.com {');
    expect(result).toContain('/srv/www/site-a');
    expect(result).toContain('/srv/www/site-b');
  });
});
