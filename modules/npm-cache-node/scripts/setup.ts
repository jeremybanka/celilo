/**
 * npm-cache-node on_install hook — Phase 1 of openspec/changes/private-npm-registry/proposal.md.
 *
 * Wires three capability calls:
 *
 *   1. public_web.registerReverseProxy — caddy fronts the cache's
 *      HTTP port (default 3000) under the npm_cache_fqdn hostname,
 *      terminating TLS with a Let's Encrypt cert (or Pebble in e2e).
 *   2. dns_registrar.registerHost — public A record for the npm
 *      hostname pointing at the firewall's external IP. This is what
 *      external clients (and the e2e suite's fw-ext vantage) hit.
 *   3. dns_internal.registerRecord (optional) — internal A record
 *      for `npm-internal.<npm_cache_fqdn>` pointing at the cache
 *      container's IP directly. Internal LAN consumers (the
 *      eventual Forgejo Actions runner, the operator's laptop, any
 *      machine in app/secure/internal zones) reach the cache
 *      without hairpin NAT through this hostname.
 *
 * Phase 4 (the `npm_registry` capability) will expand this hook with
 * capability-data emission + the issue_publish_token /
 * revoke_publish_token function implementations. For now we just
 * register endpoints — anything that needs to USE the cache configures
 * its own .npmrc manually.
 *
 * The split-horizon pattern is the same one forgejo uses for its SSH
 * hostname (git-ssh.<forgejo_fqdn>). See
 * `modules/forgejo/scripts/setup.ts` `gitSshHostname` and commit
 * 16230e7 for the rationale: from inside the LAN, the regular
 * external hostname resolves to caddy's DMZ IP. That's fine for
 * HTTPS (caddy IS the reverse proxy for npm), so we don't strictly
 * need the internal hostname today — but registering it now means
 * Phase 4 consumers can use `npm-internal.<fqdn>` to skip a caddy
 * hop. Cheap insurance.
 */

import type {
  DeployedSystem,
  DnsInternalCapability,
  DnsRegistrarCapability,
  HookLogger,
  PublicWebCapability,
} from '@celilo/capabilities';
import { defineHook } from '@celilo/capabilities';
import type { NpmCacheNodeConfig } from '../celilo/types';

export interface NpmCacheNodeSetupDeps {
  config: NpmCacheNodeConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: {
    public_web?: PublicWebCapability;
    dns_registrar?: DnsRegistrarCapability;
    dns_internal?: DnsInternalCapability;
  };
}

/**
 * Compute the dedicated internal hostname for the cache.
 *
 * Mirrors `gitSshHostname` in modules/forgejo/scripts/setup.ts. The
 * external hostname (the user-configured npm_cache_fqdn) stays the
 * primary URL; this is the LAN-internal alternative that resolves
 * directly to the cache container.
 */
export function internalNpmHostname(npmCacheFqdn: string): string {
  return `npm-internal.${npmCacheFqdn}`;
}

export async function npmCacheNodeSetup(deps: NpmCacheNodeSetupDeps): Promise<void> {
  const { config, systems, logger, capabilities } = deps;

  // The cache's own host (openspec/specs/module-systems-addressing/spec.md) —
  // ipv4_address is already CIDR-stripped.
  const containerIp = systems[0]?.ipv4_address ?? '';
  if (!containerIp) {
    throw new Error('No deployed system found');
  }
  const fqdn = config.npm_cache_fqdn;
  const cachePort = config.cache_port ?? 3000;

  // 1. Reverse-proxy via Caddy. The cache server speaks plain HTTP;
  //    caddy terminates TLS and forwards.
  if (!capabilities.public_web) {
    throw new Error('public_web capability not available — deploy a Caddy module first');
  }
  try {
    logger.info(`Registering reverse proxy: https://${fqdn} → ${containerIp}:${cachePort}`);
    await capabilities.public_web.registerReverseProxy({
      path: '/',
      targetHost: containerIp,
      targetPort: cachePort,
      hostname: fqdn,
      // No websockets — npm is plain HTTP GETs.
    });
    logger.success(`Cache reachable at https://${fqdn}/`);
  } catch (error) {
    // MissingProviderInputError must propagate so the framework can
    // run caddy's `managed_hostname` ensure interview to add the npm
    // hostname to caddy's hostnames list. Mirrors forgejo's pattern.
    if (error instanceof Error && error.name === 'MissingProviderInputError') {
      throw error;
    }
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Cache reverse-proxy registration failed: ${msg}`);
  }

  // 2. Public DNS A record. The cache speaks HTTPS — caddy fronts it
  //    on port 443, and caddy's public_web wiring has already
  //    arranged for the firewall to DNAT 443 to caddy.
  if (!capabilities.dns_registrar) {
    throw new Error(
      'dns_registrar capability not available — deploy a registrar module (namecheap) first',
    );
  }
  // No `ip` is passed, deliberately. Omitting it makes the registrar use
  // the update request's SOURCE address, which is by construction the
  // address the internet must dial to reach caddy — so it tracks a
  // changing ISP assignment on its own.
  //
  // Passing a computed copy PINS the ledger row, and `refresh_registrations`
  // then republishes that frozen value on every tick — overwriting a correct
  // record with a dead one once the ISP address moves. This module used to
  // pass `public_web.getServerIp()` here; celilo#626 is what that costs
  // (five public names dark, incl. the apt repo and module registry, while
  // every in-fleet check stayed green). See also #464 / #466.
  await registerPublicDns({
    logger,
    dns_registrar: capabilities.dns_registrar,
    fqdn,
  });

  // 3. Internal DNS — optional, best-effort. The hostname
  //    `npm-internal.<fqdn>` resolves directly to the cache
  //    container for internal LAN consumers, bypassing caddy + the
  //    firewall hairpin. Without this, internal clients can still
  //    reach the cache via the external name (resolves to caddy in
  //    split-horizon DNS), so this is purely an optimization.
  if (capabilities.dns_internal) {
    await registerInternalDns({
      logger,
      dns_internal: capabilities.dns_internal,
      fqdn,
      containerIp,
    });
  } else {
    logger.warn(
      'dns_internal capability not available — internal-LAN consumers will reach the cache via the external hostname (extra caddy hop, but functionally fine)',
    );
  }

  logger.info('npm-cache-node Phase 1 install complete.');
  logger.info(`  • Cache reachable at https://${fqdn}/`);
  if (capabilities.dns_internal) {
    logger.info(`  • Internal hostname: https://${internalNpmHostname(fqdn)}/`);
  }
  logger.info(
    `  • Upstream: ${config.upstream_registry ?? 'https://registry.npmjs.org'} (cache miss falls through)`,
  );
}

interface RegisterPublicDnsDeps {
  logger: HookLogger;
  dns_registrar: DnsRegistrarCapability;
  fqdn: string;
}

export async function registerPublicDns(deps: RegisterPublicDnsDeps): Promise<void> {
  const { logger, dns_registrar, fqdn } = deps;
  logger.info(`Registering public DNS: ${fqdn} → (source-detected)`);
  try {
    const result = await dns_registrar.registerHost({ fqdn });
    if (!result.success) {
      throw new Error(result.error ?? 'unknown dns_registrar error');
    }
    logger.success(`DNS A record set: ${fqdn} → ${result.outputs?.registered_ip ?? '(source IP)'}`);
  } catch (error) {
    // MissingProviderInputError propagates so the cross-module
    // ensure interview can add the missing domain to the
    // registrar's managed_domains list. Mirrors forgejo's pattern.
    if (error instanceof Error && error.name === 'MissingProviderInputError') {
      throw error;
    }
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`npm-cache-node DNS registration failed for ${fqdn}: ${msg}`);
  }
}

interface RegisterInternalDnsDeps {
  logger: HookLogger;
  dns_internal: DnsInternalCapability;
  fqdn: string;
  containerIp: string;
}

async function registerInternalDns(deps: RegisterInternalDnsDeps): Promise<void> {
  const { logger, dns_internal, fqdn, containerIp } = deps;
  const internalHost = internalNpmHostname(fqdn);
  logger.info(`Registering internal DNS: ${internalHost} → ${containerIp}`);
  try {
    await dns_internal.registerRecord({
      host: internalHost,
      type: 'A',
      value: containerIp,
    });
    logger.success(`Internal DNS A record set: ${internalHost} → ${containerIp}`);
  } catch (error) {
    // Non-fatal: external path still works for internal clients via
    // caddy. Log and continue.
    const msg = error instanceof Error ? error.message : String(error);
    logger.warn(`Internal DNS registration failed for ${internalHost} (non-fatal): ${msg}`);
  }
}

export default defineHook<
  NpmCacheNodeConfig,
  [],
  ['public_web', 'dns_registrar', 'dns_internal'],
  'on_install'
>({
  hook: 'on_install',
  requires: [],
  optional: ['public_web', 'dns_registrar', 'dns_internal'],
  handler: async ({ config, systems, logger, capabilities }) =>
    npmCacheNodeSetup({ config, systems, logger, capabilities }),
});
