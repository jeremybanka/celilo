/**
 * Negative recurrence gate for #328 / NEW_HOSTNAME_WIRING D2 (ce-di8, ce-phz).
 *
 * The public path of `register_route` is AUTHORITATIVE and LOUD: when a new
 * hostname cannot be made publicly reachable, the deploy must FAIL with an
 * actionable error — never swallow it as a warning and report a success that
 * never reached clients ("served but silently unreachable"). These are the
 * unit-level guards against a regression back to best-effort/swallow, run
 * deterministically (no Docker) alongside the e2e positive gate in
 * modules/celilo-website/e2e/website-deploy-new-hostname.test.ts.
 *
 * A "new hostname" = one that isn't caddy's default (first configured)
 * hostname; that is the branch that owns the public A record.
 */

import { describe, expect, test } from 'bun:test';
import type { DnsRegistrarCapability } from './dns-registrar';
import { createPublicWeb } from './public-web';
import type { HookLogger, HookResult, RouteOps, WebRoute } from './types';

const noopLogger: HookLogger = {
  info() {},
  warn() {},
  error() {},
  success() {},
};

/** Minimal in-memory RouteOps — no persistence, no conflicts. */
function fakeRouteOps(): RouteOps {
  const routes: WebRoute[] = [];
  return {
    getRoutes: (moduleId) => routes.filter((r) => r.moduleId === moduleId),
    getAllRoutes: () => routes,
    upsertRoute: (route) => {
      routes.push(route as WebRoute);
    },
    deleteRoute: () => {},
    deleteRoutesBySlug: () => {},
    deleteRoutesByModule: () => {},
  };
}

function okResult(): HookResult {
  return { success: true, outputs: {}, duration: 0 };
}

function failResult(error: string): HookResult {
  return { success: false, outputs: {}, error, duration: 0 };
}

const DOMAIN = 'iamtheinternet.org';
const DEFAULT_HOST = `www.${DOMAIN}`;
const NEW_HOST = `nexus.${DOMAIN}`;
const EXTERNAL_IP = '100.100.0.100';

/**
 * Build a public_web capability wired the way caddy wires it for a consumer,
 * with the public-path inputs overridable per test.
 */
function makePublicWeb(overrides: {
  dnsRegistrar?: DnsRegistrarCapability;
  externalIp?: string;
  hostnames?: string[];
}) {
  return createPublicWeb({
    moduleId: 'test-consumer',
    logger: noopLogger,
    config: { target_ip: '10.0.10.10' },
    secrets: {},
    routeOps: fakeRouteOps(),
    hostnames: overrides.hostnames ?? [DEFAULT_HOST],
    caddyModuleId: 'caddy',
    dnsManagedDomains: [DOMAIN],
    dnsRegistrarModuleId: 'namecheap',
    externalIp: overrides.externalIp,
    dnsRegistrar: overrides.dnsRegistrar,
    onRoutesChanged: () => {},
  });
}

const newHostRoute = { type: 'static', path: '/', hostname: NEW_HOST } as const;

describe('register_route public wiring is loud (D2 / #328)', () => {
  test('throws when the public DNS write fails — not swallowed as a warning', async () => {
    let called = false;
    const dnsRegistrar: DnsRegistrarCapability = {
      registerHost: async () => {
        called = true;
        return failResult('DDNS update rejected (bad password)');
      },
    };

    const pw = makePublicWeb({ dnsRegistrar, externalIp: EXTERNAL_IP });

    await expect(pw.register_route(newHostRoute)).rejects.toThrow(
      /Public DNS registration for nexus\.iamtheinternet\.org → 100\.100\.0\.100 failed/,
    );
    expect(called).toBe(true);
  });

  test('throws when no dns_registrar capability is available', async () => {
    const pw = makePublicWeb({ dnsRegistrar: undefined, externalIp: EXTERNAL_IP });

    await expect(pw.register_route(newHostRoute)).rejects.toThrow(
      /no dns_registrar capability is available/,
    );
  });

  test('throws when caddy has no known external IP', async () => {
    const dnsRegistrar: DnsRegistrarCapability = {
      registerHost: async () => okResult(),
    };
    const pw = makePublicWeb({ dnsRegistrar, externalIp: undefined });

    await expect(pw.register_route(newHostRoute)).rejects.toThrow(/caddy has no known external IP/);
  });

  test('positive control: succeeds (no throw) when the public write succeeds', async () => {
    const dnsRegistrar: DnsRegistrarCapability = {
      registerHost: async ({ fqdn, ip }) => {
        expect(fqdn).toBe(NEW_HOST);
        expect(ip).toBe(EXTERNAL_IP);
        return okResult();
      },
    };
    const pw = makePublicWeb({ dnsRegistrar, externalIp: EXTERNAL_IP });

    const result = await pw.register_route(newHostRoute);
    expect(result.success).toBe(true);
  });
});

describe('a hostname caddy already serves is not treated as new', () => {
  // Regression: the skip compared only against defaultHostname (hostnames[0]),
  // so the 2nd..Nth CONFIGURED hostname looked new. celilo-registry registering
  // `celilo.computer/registry` failed with "caddy has no known external IP"
  // purely because `lunacycle.net` sorted first in caddy's hostnames -- even
  // though celilo.computer was already served, already public, already holding
  // a valid cert. It took the module registry offline, which in turn blocked
  // publishing the modules needed to repair the fleet.
  const SECOND_HOST = `second.${DOMAIN}`;
  const configured = [DEFAULT_HOST, SECOND_HOST];

  test('a non-first configured hostname needs no external IP', async () => {
    const pw = makePublicWeb({ externalIp: undefined, hostnames: configured });

    // Resolves: no public re-registration is attempted, so no external IP is needed.
    await expect(
      pw.register_route({ type: 'static', path: '/registry', hostname: SECOND_HOST }),
    ).resolves.toBeDefined();
  });

  test('a non-first configured hostname does not re-register public DNS', async () => {
    let registered = false;
    const dnsRegistrar: DnsRegistrarCapability = {
      registerHost: async () => {
        registered = true;
        return okResult();
      },
    };
    const pw = makePublicWeb({ dnsRegistrar, externalIp: EXTERNAL_IP, hostnames: configured });

    await pw.register_route({ type: 'static', path: '/x', hostname: SECOND_HOST });

    expect(registered).toBe(false);
  });

  test('a hostname OUTSIDE the configured set still fails loudly', async () => {
    const dnsRegistrar: DnsRegistrarCapability = { registerHost: async () => okResult() };
    const pw = makePublicWeb({ dnsRegistrar, externalIp: undefined, hostnames: configured });

    await expect(pw.register_route(newHostRoute)).rejects.toThrow(/no known external IP/);
  });
});
