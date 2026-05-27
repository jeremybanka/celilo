/**
 * npm-cache-node — on_uninstall hook.
 *
 * Unwind the public_web reverse-proxy route. Inverse of setup.ts:
 *
 *   1. (here) public_web.unregister_routes — drop the HTTPS site block
 *   2. (out of scope) terraform destroy — torch the LXC, which takes
 *      the cache + storage with it
 *
 * Reasons we DON'T do certain things in teardown:
 *   • dns_registrar removeHost: the capability doesn't expose a
 *     removal API today (mirrors forgejo's reasoning).
 *   • dns_internal deleteRecord: the API exists (DnsInternalCapability
 *     has deleteRecord), but the record points at an internal IP
 *     that's being torn down anyway — stale internal-DNS entries
 *     are harmless after a few minutes of TTL. Phase 4 may revisit
 *     when the `npm_registry` capability lifecycle gets fleshed out.
 *
 * Failures here are warned-but-non-fatal so a transient outage
 * (Caddy unreachable) doesn't strand the module in a half-removed
 * state. Terraform destroy follows regardless.
 */

import { defineHook } from '@celilo/capabilities';
import type { HookLogger, PublicWebCapability } from '@celilo/capabilities';
import type { NpmCacheNodeConfig } from '../celilo/types';

export interface NpmCacheNodeTeardownDeps {
  config: NpmCacheNodeConfig;
  logger: HookLogger;
  capabilities: {
    public_web?: PublicWebCapability;
  };
}

export async function npmCacheNodeTeardown(
  deps: NpmCacheNodeTeardownDeps,
): Promise<void> {
  const { logger, capabilities } = deps;

  if (capabilities.public_web) {
    try {
      logger.info('Unregistering npm-cache reverse-proxy route(s) from Caddy');
      await capabilities.public_web.unregister_routes();
      logger.success('Caddy routes cleared');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`unregister_routes failed (continuing teardown): ${msg}`);
    }
  } else {
    logger.warn('public_web capability not available — skipping Caddy route cleanup');
  }
}

export default defineHook<NpmCacheNodeConfig, [], ['public_web'], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: [],
  optional: ['public_web'],
  handler: async ({ config, logger, capabilities }) =>
    npmCacheNodeTeardown({ config, logger, capabilities }),
});
