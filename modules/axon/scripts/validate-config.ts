/**
 * Axon Router Credential Validation Hook
 *
 * Tests connectivity to the router and verifies credentials by
 * logging in, querying the public IP, and logging out.
 */

import { defineHook } from '@celilo/capabilities';
import type { Fetcher, HookLogger } from '@celilo/capabilities';
import type { AxonConfig } from '../celilo/types';
import { resolveDhcpPool } from './dhcp-pool';
import { getPublicIp, routerLogin, routerLogout } from './router-api';

interface AxonSecrets {
  router_username: string;
  router_password: string;
  [key: string]: string;
}

export interface ValidateConfigDeps {
  fetchImpl: Fetcher;
  config: AxonConfig;
  secrets: AxonSecrets;
  logger: HookLogger;
}

export async function axonValidateConfig(deps: ValidateConfigDeps): Promise<{ public_ip: string }> {
  const { fetchImpl, config, secrets, logger } = deps;

  // Check the pool BEFORE dialling the router. An incoherent range is the
  // operator's typo, not a connectivity problem, and reporting it as one after
  // a login timeout sends them looking in the wrong place.
  const pool = resolveDhcpPool(config.dhcp_pool_start, config.dhcp_pool_end, config.router_ip);
  if (pool) {
    logger.info(`DHCP pool bounds look sane: ${pool.start}-${pool.end}`);
  }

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

export default defineHook<AxonConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ config, secrets, logger }) =>
    axonValidateConfig({
      fetchImpl: fetch,
      config,
      secrets: secrets as AxonSecrets,
      logger,
    }),
});
