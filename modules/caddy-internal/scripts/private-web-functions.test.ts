import { describe, expect, test } from 'bun:test';
import type { DeployedSystem, HookLogger, RunResult } from '@celilo/capabilities';
import type { CaddyInternalConfig } from '../celilo/types';
import type { PrivateRoute } from './private-routes';
import { createPrivateWeb } from './private-web-functions';

const logger: HookLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  success: () => {},
};

const systems: DeployedSystem[] = [{ ipv4_address: '10.226.1.60' } as DeployedSystem];

const config = (over: Partial<CaddyInternalConfig> = {}): CaddyInternalConfig =>
  ({
    hostname: 'caddy-int',
    hostnames: ['vpn.iamtheinternet.org'],
    routes: [],
    ...over,
  }) as CaddyInternalConfig;

interface Harness {
  written: PrivateRoute[][];
  /** The Caddyfile bodies converged — `applyRenderedConfig` ships them on stdin. */
  converged: string[];
  cap: ReturnType<typeof createPrivateWeb>;
}

function harness(over: Partial<CaddyInternalConfig> = {}, consumer = 'hello-private-foo'): Harness {
  const written: PrivateRoute[][] = [];
  const converged: string[] = [];
  const cap = createPrivateWeb({
    config: config(over),
    systems,
    logger,
    consumerModuleId: consumer,
    run: (_cmd: string, opts?: { input?: string }): RunResult => {
      if (opts?.input) converged.push(opts.input);
      return { ok: true, stdout: '', stderr: '' };
    },
    writeRoutes: (routes) => written.push(routes),
    uploadDirectory: () => 3,
  });
  return { written, converged, cap };
}

describe('private_web never reaches for public ingress', () => {
  test('the rendered config it converges asks for an internal certificate', async () => {
    const h = harness();
    await h.cap.publishStaticSite({ path: '/foo', sourceDir: '/tmp/site' });
    const converged = h.converged.join('\n');
    expect(converged).toContain('tls internal');
    expect(converged).not.toContain('acme');
  });
});

describe('routes are scoped to the calling module', () => {
  test('a route records the consumer, not the provider', async () => {
    const h = harness();
    await h.cap.publishStaticSite({ path: '/foo', sourceDir: '/tmp/site' });
    expect(h.written.at(-1)?.[0]?.module_id).toBe('hello-private-foo');
  });

  test('withdrawConsumer leaves other consumers untouched', async () => {
    const existing: PrivateRoute[] = [
      {
        module_id: 'hello-private-foo',
        slug: 'a',
        type: 'static',
        path: '/foo',
        hostname: 'vpn.iamtheinternet.org',
      },
      {
        module_id: 'hello-private-bar',
        slug: 'b',
        type: 'static',
        path: '/bar',
        hostname: 'vpn.iamtheinternet.org',
      },
    ];
    const h = harness({ routes: existing });
    await h.cap.withdrawConsumer();
    expect(h.written.at(-1)?.map((r) => r.module_id)).toEqual(['hello-private-bar']);
  });

  test('withdrawing nothing writes nothing — module remove runs on consumers that never registered', async () => {
    const h = harness();
    await h.cap.withdrawConsumer();
    expect(h.written).toEqual([]);
  });

  test('no consumer means no route: an unowned route could never be withdrawn', async () => {
    const h = harness({}, '');
    await expect(h.cap.publishStaticSite({ path: '/foo', sourceDir: '/tmp/s' })).rejects.toThrow(
      /no consumer module/,
    );
  });
});

describe('hostnames', () => {
  test('a route naming an unserved hostname is refused, with the fix', async () => {
    const h = harness();
    await expect(
      h.cap.registerReverseProxy({
        path: '/api',
        targetHost: '10.226.20.5',
        targetPort: 8080,
        hostname: 'nope.example.org',
      }),
    ).rejects.toThrow(/module config set caddy-internal hostnames/);
  });

  test('defaultHostname is the first configured name', () => {
    const h = harness({ hostnames: ['first.example.org', 'second.example.org'] });
    expect(h.cap.defaultHostname).toBe('first.example.org');
  });
});

describe('reverse proxy validation', () => {
  test('a loopback backend is refused — it would serve the ingress its own port', async () => {
    const h = harness();
    await expect(
      h.cap.registerReverseProxy({ path: '/api', targetHost: '127.0.0.1', targetPort: 8080 }),
    ).rejects.toThrow(/loopback/);
    expect(h.written).toEqual([]);
  });
});

describe('getCaCertificate', () => {
  test('refuses to hand out anything that is not a certificate', async () => {
    const cap = createPrivateWeb({
      config: config(),
      systems,
      logger,
      consumerModuleId: 'hello-private-foo',
      run: () => ({ ok: true, stdout: '', stderr: '' }),
      writeRoutes: () => {},
      uploadDirectory: () => 0,
    });
    await expect(cap.getCaCertificate()).rejects.toThrow(/not PEM-encoded/);
  });

  test('returns the PEM when the host has one', async () => {
    const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
    const cap = createPrivateWeb({
      config: config(),
      systems,
      logger,
      consumerModuleId: 'hello-private-foo',
      run: () => ({ ok: true, stdout: pem, stderr: '' }),
      writeRoutes: () => {},
      uploadDirectory: () => 0,
    });
    expect(await cap.getCaCertificate()).toBe(`${pem}\n`);
  });
});
