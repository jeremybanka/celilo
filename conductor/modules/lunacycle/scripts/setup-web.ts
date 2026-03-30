/**
 * LunaCycle on_install hook
 *
 * Registers routes with the public_web capability and uploads static assets
 * to the Caddy web server.
 */

import type { HookContext } from '../../../backend/src/hooks/types';

interface PublicWebCapability {
  register_route(request: {
    slug: string;
    type: 'static' | 'reverse_proxy';
    path: string;
    moduleId: string;
    targetHost?: string;
    targetPort?: number;
    websocket?: boolean;
  }): Promise<{ success: boolean; caddyPath?: string }>;

  upload_static_assets(request: {
    slug: string;
    sourceDir: string;
  }): Promise<{ success: boolean; filesUploaded: number; contentHash: string }>;
}

export default async function setupWeb(context: HookContext): Promise<Record<string, unknown>> {
  const { config, logger, capabilities } = context;

  const publicWeb = capabilities?.public_web as PublicWebCapability | undefined;
  if (!publicWeb) {
    throw new Error('public_web capability not available. Is caddy deployed?');
  }

  const moduleId = 'lunacycle';
  const containerIp = String(config.container_ip || '').split('/')[0];
  const appPort = Number(config.app_port || 3000);

  // Register static asset route
  logger.info('Registering static asset route at /lunacycle...');
  await publicWeb.register_route({
    slug: 'lunacycle',
    type: 'static',
    path: '/lunacycle',
    moduleId,
  });

  // Register API reverse proxy route with WebSocket support
  logger.info('Registering API proxy route at /lunacycle/api...');
  await publicWeb.register_route({
    slug: 'lunacycle',
    type: 'reverse_proxy',
    path: '/lunacycle/api',
    moduleId,
    targetHost: containerIp,
    targetPort: appPort,
    websocket: true,
  });

  // Upload static assets
  const buildArtifactsDir = String(config.build_artifacts_dir || '');
  if (!buildArtifactsDir) {
    logger.warn('No build artifacts directory configured. Skipping static asset upload.');
    return { routes_registered: true, assets_uploaded: false };
  }

  logger.info('Uploading static assets to Caddy...');
  const uploadResult = await publicWeb.upload_static_assets({
    slug: 'lunacycle',
    sourceDir: `${buildArtifactsDir}/dist/client`,
  });

  logger.success(
    `Uploaded ${uploadResult.filesUploaded} files (hash: ${uploadResult.contentHash.slice(0, 12)}...)`,
  );

  return {
    routes_registered: true,
    assets_uploaded: true,
    content_hash: uploadResult.contentHash,
  };
}
