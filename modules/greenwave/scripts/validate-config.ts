/**
 * GreenWave Router Credential Validation Hook
 *
 * Tests connectivity to the router and verifies credentials by
 * logging in, querying the public IP, and logging out.
 */

import { defineHook } from '@celilo/capabilities';
import type { Fetcher, HookLogger } from '@celilo/capabilities';
import type { GreenwaveConfig } from '../celilo/types';
import { getPublicIp, routerLogin, routerLogout } from './router-api';

interface GreenwaveSecrets {
  router_username: string;
  router_password: string;
  [key: string]: string;
}

export interface ValidateConfigDeps {
  fetchImpl: Fetcher;
  config: GreenwaveConfig;
  secrets: GreenwaveSecrets;
  logger: HookLogger;
}

export async function greenwaveValidateConfig(
  deps: ValidateConfigDeps,
): Promise<{ public_ip: string }> {
  const { fetchImpl, config, secrets, logger } = deps;

  logger.info(`Connecting to router at ${config.router_ip}...`);

  const session = await routerLogin(
    config.router_ip,
    secrets.router_username,
    secrets.router_password,
    fetchImpl,
  );

  try {
    logger.success('Router login successful');
    logger.info('Querying public IP...');
    const publicIp = await getPublicIp(session);
    logger.success(`Public IP: ${publicIp}`);
    return { public_ip: publicIp };
  } finally {
    await routerLogout(session);
    logger.info('Router session closed');
  }
}

export default defineHook<GreenwaveConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ config, secrets, logger }) =>
    greenwaveValidateConfig({
      fetchImpl: fetch,
      config,
      secrets: secrets as GreenwaveSecrets,
      logger,
    }),
});
