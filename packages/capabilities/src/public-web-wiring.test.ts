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

/**
 * Build a public_web capability wired the way caddy wires it for a consumer,
 * with the public-path inputs overridable per test.
 */
function makePublicWeb(overrides: {
  dnsRegistrar?: DnsRegistrarCapability;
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

    const pw = makePublicWeb({ dnsRegistrar });

    await expect(pw.register_route(newHostRoute)).rejects.toThrow(
      /Public DNS registration for nexus\.iamtheinternet\.org failed/,
    );
    expect(called).toBe(true);
  });

  test('throws when no dns_registrar capability is available', async () => {
    const pw = makePublicWeb({ dnsRegistrar: undefined });

    await expect(pw.register_route(newHostRoute)).rejects.toThrow(
      /no dns_registrar capability is available/,
    );
  });

  // #464 regression guard. This used to throw "caddy has no known external IP",
  // and it threw on every real fleet: caddy produced a `public_ip` hook output
  // that its manifest never declared, so nothing stored it. Registration must
  // not depend on a stored external IP — there no longer is one.
  test('registers without any external IP, because none is needed', async () => {
    const dnsRegistrar: DnsRegistrarCapability = {
      registerHost: async () => okResult(),
    };
    const pw = makePublicWeb({ dnsRegistrar });

    const result = await pw.register_route(newHostRoute);
    expect(result.success).toBe(true);
  });

  test('positive control: succeeds (no throw) when the public write succeeds', async () => {
    const dnsRegistrar: DnsRegistrarCapability = {
      registerHost: async (request) => {
        expect(request.fqdn).toBe(NEW_HOST);
        // A name and nothing else. The registrar publishes the update's SOURCE
        // address, which is by construction the address the internet must
        // dial; there is no longer any way to supply one (design.md D1).
        expect(Object.keys(request)).toEqual(['fqdn']);
        return okResult();
      },
    };
    const pw = makePublicWeb({ dnsRegistrar });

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

  test('a non-first configured hostname registers nothing publicly', async () => {
    const pw = makePublicWeb({ hostnames: configured });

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
    const pw = makePublicWeb({ dnsRegistrar, hostnames: configured });

    await pw.register_route({ type: 'static', path: '/x', hostname: SECOND_HOST });

    expect(registered).toBe(false);
  });

  // A hostname outside the configured set IS new, so it gets a public record —
  // that is D1's entire purpose (reachable from a single deploy). It previously
  // "failed loudly" only as a side effect of the missing-external-IP guard,
  // which fired on a correct fleet. Genuine out-of-scope names are still caught,
  // by the managed-DOMAIN check that raises MissingProviderInputError.
  test('a hostname outside the configured set is registered as new', async () => {
    let registeredFqdn: string | undefined;
    const dnsRegistrar: DnsRegistrarCapability = {
      registerHost: async ({ fqdn }) => {
        registeredFqdn = fqdn;
        return okResult();
      },
    };
    const pw = makePublicWeb({ dnsRegistrar, hostnames: configured });

    await pw.register_route(newHostRoute);

    expect(registeredFqdn).toBe(NEW_HOST);
  });
});
