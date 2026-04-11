/**
 * Authentik Teardown Hook (on_uninstall)
 *
 * Cleans up:
 * 1. Reverse proxy routes from caddy
 */

import type { HookContext } from '@conductor/capabilities';

interface PublicWebCapability {
  unregister_routes(): Promise<void>;
}

export default async function teardown(context: HookContext): Promise<Record<string, unknown>> {
  const { logger } = context;

  // Unregister routes from caddy. After HOOK_API_V2 Phase 5 (D5),
  // unregister_routes() takes no arguments and removes every route
  // owned by THIS module — moduleId is captured by the framework
  // when it constructs the public_web capability.
  const publicWeb = context.capabilities?.public_web as PublicWebCapability | undefined;
  if (publicWeb) {
    logger.info('Unregistering reverse proxy routes...');
    try {
      await publicWeb.unregister_routes();
      logger.success('Routes unregistered');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Route cleanup failed (may already be gone): ${msg}`);
    }
  }

  return {};
}
