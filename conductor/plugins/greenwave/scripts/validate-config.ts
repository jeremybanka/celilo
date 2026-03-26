/**
 * GreenWave Router Credential Validation Hook
 *
 * Tests connectivity to the router and verifies credentials by
 * logging in, querying the public IP, and logging out.
 */

import type { HookContext } from '../../../backend/src/hooks/types';
import { getPublicIp, routerLogin, routerLogout } from './router-api';

export default async function validateConfig(
  context: HookContext,
): Promise<Record<string, unknown>> {
  const config = context.config as { router_ip: string };
  const secrets = context.secrets as { router_username: string; router_password: string };
  const { logger } = context;

  logger.info(`Connecting to router at ${config.router_ip}...`);

  const session = await routerLogin(config.router_ip, secrets.router_username, secrets.router_password);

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
