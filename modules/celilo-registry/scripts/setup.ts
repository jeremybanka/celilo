import { defineHook } from '@celilo/capabilities';
import type { CeliloRegistryConfig } from '../celilo/types';

export default defineHook<
  CeliloRegistryConfig,
  [],
  ['public_web', 'dns_registrar'],
  'on_install'
>({
  hook: 'on_install',
  requires: [],
  optional: ['public_web', 'dns_registrar'],
  handler: async ({ config, logger, capabilities }) => {
    if (!capabilities.public_web) {
      throw new Error(
        'public_web capability not available — deploy a Caddy module first',
      );
    }

    const domain = config.domain || 'celilo.computer';
    const pathPrefix = config.path_prefix || '/registry';
    const containerIp = String(
      (config as unknown as Record<string, unknown>).target_ip || '',
    ).split('/')[0];

    if (!containerIp) {
      throw new Error('No container IP found — check module config');
    }

    const registryPort = 3000;

    logger.info(`Registering reverse proxy: ${domain}${pathPrefix} → ${containerIp}:${registryPort}`);

    await capabilities.public_web.registerReverseProxy({
      path: pathPrefix,
      targetHost: containerIp,
      targetPort: registryPort,
      customDomain: domain,
    });

    logger.success(`Registry route registered at https://${domain}${pathPrefix}`);
  },
});
