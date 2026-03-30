/**
 * LunaCycle on_uninstall hook
 *
 * Removes routes and static assets from the Caddy web server.
 */

import type { HookContext } from '../../../backend/src/hooks/types';

interface PublicWebCapability {
  unregister_routes(request: { slug: string }): Promise<void>;
}

export default async function teardownWeb(context: HookContext): Promise<Record<string, unknown>> {
  const { logger, capabilities } = context;

  const publicWeb = capabilities?.public_web as PublicWebCapability | undefined;
  if (!publicWeb) {
    logger.warn('public_web capability not available. Routes may need manual cleanup.');
    return {};
  }

  logger.info('Removing lunacycle routes and static assets from Caddy...');
  await publicWeb.unregister_routes({ slug: 'lunacycle' });
  logger.success('Routes and static assets removed.');

  return {};
}
