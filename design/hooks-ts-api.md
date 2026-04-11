/**
 * LunaCycle on_install hook
 *
 * Registers routes with the public_web capability and uploads static assets
 * to the Caddy web server.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HookContext } from '@conductor/capabilities';

// we shouldn't have to define this type
interface IdpCapability {
  create_oidc_client(request: {
    client_name: string;
    redirect_uris: string[];
    client_type?: 'public' | 'confidential';
    groups?: string[];
  }): Promise<{ client_id: string; client_secret: string; provider_id: number; application_slug: string }>;

  create_user(request: {
    username: string;
    email: string;
    password: string;
    groups?: string[];
  }): Promise<{ user_id: number; created: boolean }>;
}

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
    moduleId, // lots of redundancy here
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
  // type of config.build_artifacts_dir? || "" is sub-optimal
  if (!buildArtifactsDir) {
    logger.warn('No build artifacts directory configured. Skipping static asset upload.');
    return { routes_registered: true, assets_uploaded: false };
  }

  // Write production config.js into the build output before uploading to Caddy.
  // The build includes a dev-defaults config.js from public/ — overwrite it with real values.
  const primaryDomain = String(config.primary_domain || '');
  // why is the type of `config.primary_domain` any?
  // || "" is probably a bad practice. we should crash if not set.
  const publicHost = `www.${primaryDomain}`;
  const authentikApp = String(config.idp_application || 'lunacycle');
  // Why is this type `any` ?
  const configJs = [
    'window.__LUNACYCLE_CONFIG__ = {',
    `  AUTHENTIK_URL: "https://auth.${primaryDomain}/application/o",`,
    `  CLIENT_ID: "lunacycle-web",`,
    `  APPLICATION_SLUG: "${authentikApp}",`,
    `  REDIRECT_URI: "https://${publicHost}/lunacycle/auth/callback"`,
    '};',
    '',
  ].join('\n');
  const configPath = join(buildArtifactsDir, 'dist', 'apps', 'lunacycle-web', 'config.js');
  writeFileSync(configPath, configJs, 'utf-8');
  logger.info('Wrote production config.js');

  logger.info('Uploading static assets to Caddy...');
  const uploadResult = await publicWeb.upload_static_assets({
    slug: 'lunacycle',
    sourceDir: `${buildArtifactsDir}/dist/apps/lunacycle-web`,
  });

  logger.success(
    `Uploaded ${uploadResult.filesUploaded} files (hash: ${uploadResult.contentHash.slice(0, 12)}...)`,
  );

  // Register OIDC client with Authentik (if idp capability is available)
  const idp = capabilities?.idp as IdpCapability | undefined;
  let oidcClientId: string | undefined;

  if (idp) {
    logger.info('Registering OIDC client with Authentik...');
    const oidcResult = await idp.create_oidc_client({
      client_name: 'lunacycle',
      redirect_uris: [`https://${publicHost}/lunacycle/auth/callback`],
      client_type: 'public',
      groups: ['lunacycle-admins', 'lunacycle-family', 'lunacycle-users'],
    });
    oidcClientId = oidcResult.client_id;
    logger.success(`OIDC client created: ${oidcResult.client_id} (slug: ${oidcResult.application_slug})`);

    // Create default admin user (idempotent — skips if already exists)
    const userResult = await idp.create_user({
      username: 'lunacycle_admin',
      email: 'lunacycle_admin@example.com',
      password: 'lunacycle-rules',
      groups: ['lunacycle-admins'],
    });
    logger.success(
      userResult.created
        ? 'Created default admin user: lunacycle_admin'
        : 'Default admin user already exists, skipping',
    );
  } else {
    logger.warn('idp capability not available — skipping OIDC client registration');
  }

  return {
    routes_registered: true,
    assets_uploaded: true,
    content_hash: uploadResult.contentHash,
    oidc_client_id: oidcClientId,
  };
}
