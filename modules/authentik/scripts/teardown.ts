/**
 * Authentik Teardown Hook (on_uninstall)
 *
 * Cleans up:
 * 1. Reverse proxy routes from caddy
 */

import type { HookContext } from '../../../backend/src/hooks/types';

interface PublicWebCapability {
  unregister_routes(opts: { slug: string }): Promise<void>;
}

export default async function teardown(context: HookContext): Promise<Record<string, unknown>> {
  const { logger } = context;

  // Unregister routes from caddy
  const publicWeb = context.capabilities?.public_web as PublicWebCapability | undefined;
  if (publicWeb) {
    logger.info('Unregistering reverse proxy routes...');
    try {
      await publicWeb.unregister_routes({ slug: 'authentik' });
      logger.success('Routes unregistered');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Route cleanup failed (may already be gone): ${msg}`);
    }
  }

  return {};
}
