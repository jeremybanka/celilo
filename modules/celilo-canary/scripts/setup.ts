import type {
  DeployedSystem,
  HookLogger,
  PrivateWebCapability,
  RegisterReverseProxyRequest,
} from '@celilo/capabilities';
import { defineHook } from '@celilo/capabilities';
import type { CeliloCanaryConfig } from '../celilo/types';

export interface CanarySetupDeps {
  config: CeliloCanaryConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  privateWeb: PrivateWebCapability;
}

export async function setupCanary(deps: CanarySetupDeps): Promise<void> {
  const { config, systems, logger, privateWeb } = deps;
  const targetHost = systems[0]?.ipv4_address;
  if (!targetHost) throw new Error('No deployed system found');

  const request: RegisterReverseProxyRequest = {
    path: config.route_path ?? '/canary',
    targetHost,
    targetPort: config.listen_port ?? 8080,
  };

  logger.info(
    `Registering private route: https://${privateWeb.defaultHostname}${request.path} → ${request.targetHost}:${request.targetPort}`,
  );
  const result = await privateWeb.registerReverseProxy(request);
  if (!result.success) {
    throw new Error('private_web route registration failed');
  }
  logger.success(`Canary reachable at https://${privateWeb.defaultHostname}${request.path}/`);
}

export default defineHook<CeliloCanaryConfig, ['private_web'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['private_web'],
  optional: [],
  handler: async ({ config, systems, logger, capabilities }) =>
    setupCanary({ config, systems, logger, privateWeb: capabilities.private_web }),
});
