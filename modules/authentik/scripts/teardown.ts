/**
 * Authentik Teardown Hook (on_uninstall)
 *
 * Cleans up:
 * 1. Reverse proxy routes from caddy
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook name +
 * typed config + framework-managed capability logging.
 */

import { defineHook } from '@conductor/capabilities';
import type { AuthentikConfig } from '../conductor/types';

export default defineHook<AuthentikConfig, [], ['public_web'], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: [],
  optional: ['public_web'],
  handler: async ({ logger, capabilities }) => {
    // unregister_routes() takes no arguments — moduleId is captured by
    // the framework when public_web is constructed (HOOK_API_V2 D5).
    if (capabilities.public_web) {
      try {
        await capabilities.public_web.unregister_routes();
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.warn(`Route cleanup failed (may already be gone): ${msg}`);
      }
    }
  },
});
