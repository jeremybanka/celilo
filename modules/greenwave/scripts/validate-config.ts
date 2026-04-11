/**
 * GreenWave Router Credential Validation Hook
 *
 * Tests connectivity to the router and verifies credentials by
 * logging in, querying the public IP, and logging out.
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'validate_config'.
 * The returned `{ public_ip }` is captured by the framework as a secret
 * — see SecretCapturingHookOutput in @conductor/capabilities/contracts.
 */

import { defineHook } from '@conductor/capabilities';
import type { GreenwaveConfig } from '../conductor/types';
import { getPublicIp, routerLogin, routerLogout } from './router-api';

interface GreenwaveSecrets {
  router_username: string;
  router_password: string;
  [key: string]: string;
}

export default defineHook<GreenwaveConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ config, secrets, logger }) => {
    const typedSecrets = secrets as GreenwaveSecrets;
    logger.info(`Connecting to router at ${config.router_ip}...`);

    const session = await routerLogin(
      config.router_ip,
      typedSecrets.router_username,
      typedSecrets.router_password,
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
  },
});
