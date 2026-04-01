import { describe, expect, test } from 'vitest';
import { generateCaddyfile, type CaddyfileConfig } from './caddyfile-generator';
import type { WebRoute } from '../../../backend/src/db/schema';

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

  test('generates reverse_proxy route block', () => {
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
    expect(result).toContain('handle /lunacycle/api/* {');
    expect(result).toContain('reverse_proxy 10.0.20.5:3000');
  });

  test('adds WebSocket transport for websocket routes', () => {
    const routes = [
      makeRoute({
        slug: 'lunacycle',
        type: 'reverse_proxy',
        path: '/lunacycle/api',
        targetHost: '10.0.20.5',
        targetPort: 3000,
        websocket: true,
      }),
    ];
    const result = generateCaddyfile(routes, defaultConfig);
    expect(result).toContain('transport http {');
    expect(result).toContain('versions h2c 2');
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

    const apiIndex = result.indexOf('/lunacycle/api');
    const staticIndex = result.indexOf('handle_path /lunacycle');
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
