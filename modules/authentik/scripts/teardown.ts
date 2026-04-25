/**
 * Authentik Teardown Hook (on_uninstall)
 *
 * Cleans up:
 * 1. Reverse proxy routes from caddy
 */

import { defineHook } from '@celilo/capabilities';
import type { HookLogger, PublicWebCapability } from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';

export interface AuthentikTeardownDeps {
  logger: HookLogger;
  capabilities: { public_web?: PublicWebCapability };
}

export async function authentikTeardown(deps: AuthentikTeardownDeps): Promise<void> {
  const { logger, capabilities } = deps;
  if (capabilities.public_web) {
    try {
      await capabilities.public_web.unregister_routes();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Route cleanup failed (may already be gone): ${msg}`);
    }
  }
}

export default defineHook<AuthentikConfig, [], ['public_web'], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: [],
  optional: ['public_web'],
  handler: async ({ logger, capabilities }) =>
    authentikTeardown({ logger, capabilities }),
});
