/**
 * Axon on_install hook.
 *
 * Applies the operator's DHCP address-pool bounds to the router, when they set
 * any. Everything else about this module is driven by consumers through the
 * firewall and dhcp_server capabilities; the pool is the one thing the router
 * owns on its own behalf, so it belongs here rather than in a capability call.
 *
 * Leaving `dhcp_pool_start`/`dhcp_pool_end` unset is supported and means "leave
 * the router's pool alone" — importing this module must not silently re-range
 * the DHCP server of a network that was working fine.
 */

import { defineHook } from '@celilo/capabilities';
import type { Fetcher, HookLogger } from '@celilo/capabilities';
import type { AxonConfig } from '../celilo/types';
import { resolveDhcpPool } from './dhcp-pool';
import { createIspRouter } from './isp-router-functions';

interface AxonSecrets {
  router_username: string;
  router_password: string;
  [key: string]: string;
}

export interface AxonOnInstallDeps {
  config: AxonConfig;
  secrets: AxonSecrets;
  logger: HookLogger;
  fetchImpl: Fetcher;
}

export async function axonOnInstall(deps: AxonOnInstallDeps): Promise<void> {
  const { config, secrets, logger, fetchImpl } = deps;

  // Throws on an incoherent pool. validate_config has already rejected these at
  // config time; re-running the same check here keeps a hand-edited config from
  // reaching the device.
  const pool = resolveDhcpPool(config.dhcp_pool_start, config.dhcp_pool_end, config.router_ip);

  if (!pool) {
    logger.info('No DHCP pool bounds configured -- leaving the router pool as-is');
    return;
  }

  const router = createIspRouter({
    routerIp: config.router_ip,
    routerUsername: secrets.router_username,
    routerPassword: secrets.router_password,
    fetchImpl,
  });

  const before = await router.getDhcpPool();
  if (before.start === pool.start && before.end === pool.end) {
    logger.info(`DHCP pool already ${pool.start}-${pool.end}`);
    return;
  }

  logger.info(
    `Setting DHCP pool to ${pool.start}-${pool.end} (was ${before.start}-${before.end})...`,
  );
  await router.setDhcpPool(pool.start, pool.end);

  // Read back rather than trusting the write. This device is known to accept a
  // DHCP write, report success, and regenerate the value later (celilo#739) --
  // that was DNSServers, and whether the pool bounds behave the same way is
  // unmeasured. A read-back proves the device took it; it cannot prove it
  // sticks, so a later drift would surface as a pool that has silently widened.
  const after = await router.getDhcpPool();
  if (after.start !== pool.start || after.end !== pool.end) {
    throw new Error(
      `Router did not accept the DHCP pool: wanted ${pool.start}-${pool.end}, ` +
        `it reports ${after.start}-${after.end}`,
    );
  }
  logger.success(`DHCP pool set to ${pool.start}-${pool.end}`);
}

export default defineHook<AxonConfig, [], [], 'on_install'>({
  hook: 'on_install',
  requires: [],
  handler: async ({ config, secrets, logger }) =>
    axonOnInstall({
      config,
      secrets: secrets as AxonSecrets,
      logger,
      fetchImpl: fetch,
    }),
});
