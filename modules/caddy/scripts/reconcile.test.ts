import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type { WebRoute } from '@celilo/capabilities';
import { reconcileCaddyfile, servedHostnames } from './reconcile';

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
  test('renders REAL reverse_proxy blocks from routes and converges them', () => {
    const runner = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);

    const served = reconcileCaddyfile({
      routes: [route({ hostname: 'apt.example.com', targetHost: '10.0.20.50', targetPort: 8080 })],
      extraHostnames: ['www.example.com'],
      email: 'admin@example.com',
      caddyIp: '10.0.10.10',
      run: runner.run,
      logger,
    });

    expect(served).toEqual(['apt.example.com', 'www.example.com']);
    expect(runner.calls).toHaveLength(1);
    const cmd = runner.calls[0].cmd;
    expect(cmd).toContain('root@10.0.10.10');
    // The converge writes /etc/caddy/Caddyfile, validates, then hot-reloads.
    expect(cmd).toContain('caddy validate --config');
    expect(cmd).toContain('caddy reload --config');
    // The rendered Caddyfile rides stdin (not the command line).
    const caddyfile = runner.calls[0].input ?? '';
    // The routed hostname gets a real reverse_proxy — NOT the placeholder that
    // generateCaddyfile([], …) produced in the ISS-0032 outage.
    expect(caddyfile).toContain('apt.example.com');
    expect(caddyfile).toContain('reverse_proxy 10.0.20.50:8080');
    // The route-less extra still gets a site block (its own cert), placeholder body.
    expect(caddyfile).toContain('www.example.com');
  });

  test('throws when the converge fails on the caddy host', () => {
    const runner = createMockRunner([
      { match: /^ssh /, result: { ok: false, stdout: '', stderr: 'CELILO_VALIDATE_FAILED' } },
    ]);
    expect(() =>
      reconcileCaddyfile({
        routes: [route({ hostname: 'apt.example.com' })],
        extraHostnames: [],
        email: 'admin@example.com',
        caddyIp: '10.0.10.10',
        run: runner.run,
        logger,
      }),
    ).toThrow(/Caddyfile converge failed/);
  });

  test('converges a route-less config when there are no served hostnames', () => {
    // Removing the last consumer must not fail the reconcile — failing left
    // the stale Caddyfile live, so the "removed" site kept serving.
    const runner = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    const served = reconcileCaddyfile({
      routes: [],
      extraHostnames: [],
      email: 'admin@example.com',
      caddyIp: '10.0.10.10',
      run: runner.run,
      logger,
    });

    expect(served).toEqual([]);
    expect(runner.calls).toHaveLength(1);
    const caddyfile = runner.calls[0].input ?? '';
    expect(caddyfile).toContain('email admin@example.com');
    expect(caddyfile).not.toContain('reverse_proxy');
    expect(caddyfile).not.toContain('/srv/www/');
  });
});
