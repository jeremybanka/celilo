import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type { WebRoute } from '@celilo/capabilities';
import { reconcileCaddyfile, servedHostnames } from './reconcile';
import type { RemoteExec } from './setup-network';

const logger = createSilentLogger();

function route(partial: Partial<WebRoute>): WebRoute {
  return {
    id: 1,
    slug: 'slug',
    moduleId: 'mod',
    type: 'reverse_proxy',
    path: '/',
    hostname: 'x.example.com',
    targetHost: '10.0.0.1',
    targetPort: 8080,
    websocket: false,
    contentHash: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...partial,
  };
}

describe('servedHostnames', () => {
  test('route hostnames first (first-seen order), then extras, deduped', () => {
    const routes = [
      route({ hostname: 'apt.example.com' }),
      route({ hostname: 'auth.example.com' }),
      route({ hostname: 'apt.example.com', path: '/v2' }),
    ];
    expect(servedHostnames(routes, ['www.example.com', 'apt.example.com'])).toEqual([
      'apt.example.com',
      'auth.example.com',
      'www.example.com',
    ]);
  });

  test('empty routes → just the extras', () => {
    expect(servedHostnames([], ['www.example.com'])).toEqual(['www.example.com']);
  });

  test('skips empty hostnames', () => {
    expect(servedHostnames([route({ hostname: '' })], [''])).toEqual([]);
  });
});

describe('reconcileCaddyfile (ISS-0032)', () => {
  test('renders REAL reverse_proxy blocks from routes and ships them', () => {
    const shipped: string[] = [];
    const reloaded: string[] = [];
    const remoteExec: RemoteExec = {
      installCaddyfile: (_host, caddyfile) => shipped.push(caddyfile),
      reloadCaddy: (host) => reloaded.push(host),
      certExists: () => true,
    };

    const served = reconcileCaddyfile({
      routes: [route({ hostname: 'apt.example.com', targetHost: '10.0.20.50', targetPort: 8080 })],
      extraHostnames: ['www.example.com'],
      email: 'admin@example.com',
      caddyIp: '10.0.10.10',
      remoteExec,
      logger,
    });

    expect(served).toEqual(['apt.example.com', 'www.example.com']);
    expect(reloaded).toEqual(['10.0.10.10']);
    expect(shipped).toHaveLength(1);
    // The routed hostname gets a real reverse_proxy — NOT the placeholder that
    // generateCaddyfile([], …) produced in the ISS-0032 outage.
    expect(shipped[0]).toContain('apt.example.com');
    expect(shipped[0]).toContain('reverse_proxy 10.0.20.50:8080');
    // The route-less extra still gets a site block (its own cert), placeholder body.
    expect(shipped[0]).toContain('www.example.com');
  });

  test('throws when there are no served hostnames at all', () => {
    const remoteExec: RemoteExec = {
      installCaddyfile: () => {},
      reloadCaddy: () => {},
      certExists: () => true,
    };
    expect(() =>
      reconcileCaddyfile({
        routes: [],
        extraHostnames: [],
        email: 'admin@example.com',
        caddyIp: '10.0.10.10',
        remoteExec,
        logger,
      }),
    ).toThrow(/no served hostnames/);
  });
});
