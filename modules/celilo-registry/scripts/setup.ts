import { defineHook } from '@celilo/capabilities';
import type { DeployedSystem, HookLogger, PublicWebCapability } from '@celilo/capabilities';
import type { CeliloRegistryConfig } from '../celilo/types';

export interface RegistrySetupDeps {
  config: CeliloRegistryConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { public_web?: PublicWebCapability };
}

export async function registrySetup(deps: RegistrySetupDeps): Promise<void> {
  const { config, systems, logger, capabilities } = deps;

  if (!capabilities.public_web) {
    throw new Error(
      'public_web capability not available — deploy a Caddy module first',
    );
  }

  const domain = config.domain || 'celilo.computer';
  const pathPrefix = config.path_prefix || '/registry';
  const containerIp = systems[0]?.ipv4_address ?? '';

  if (!containerIp) {
    throw new Error('No deployed system found');
  }

  const registryPort = 3000;

  logger.info(
    `Registering reverse proxy: ${domain}${pathPrefix} → ${containerIp}:${registryPort}`,
  );

  await capabilities.public_web.registerReverseProxy({
    path: pathPrefix,
    targetHost: containerIp,
    targetPort: registryPort,
    hostname: domain,
  });

  logger.success(`Registry route registered at https://${domain}${pathPrefix}`);
}

export default defineHook<
  CeliloRegistryConfig,
  [],
  ['public_web', 'dns_registrar'],
  'on_install'
>({
  hook: 'on_install',
  requires: [],
  optional: ['public_web', 'dns_registrar'],
  handler: async ({ config, systems, logger, capabilities }) =>
    registrySetup({ config, systems, logger, capabilities }),
});
