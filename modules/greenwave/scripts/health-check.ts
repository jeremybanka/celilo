/**
 * GreenWave Router Health Check
 *
 * Verifies:
 * 1. Router is accessible
 * 2. Can authenticate
 * 3. Port forwards are active
 * 4. Public IP is reachable
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'health_check'
 * + the typed HealthCheckOutput return shape.
 */

import { defineHook } from '@conductor/capabilities';
import type { HealthCheckItem } from '@conductor/capabilities';
import type { GreenwaveConfig } from '../conductor/types';
import { getPublicIp, listPortForwards, routerLogin, routerLogout } from './router-api';

interface GreenwaveSecrets {
  router_username: string;
  router_password: string;
  [key: string]: string;
}

export default defineHook<GreenwaveConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, secrets, logger }) => {
    const typedSecrets = secrets as GreenwaveSecrets;
    const checks: HealthCheckItem[] = [];

    // Check 1: Router accessible + auth
    logger.info(`Checking router at ${config.router_ip}...`);
    let session;
    try {
      session = await routerLogin(
        config.router_ip,
        typedSecrets.router_username,
        typedSecrets.router_password,
      );
      checks.push({
        name: 'router_access',
        status: 'pass',
        message: 'Router accessible and authenticated',
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      checks.push({
        name: 'router_access',
        status: 'fail',
        message: `Cannot reach router: ${msg}`,
      });
      return { status: 'unhealthy', checks };
    }

    try {
      // Check 2: Public IP
      logger.info('Checking public IP...');
      try {
        const publicIp = await getPublicIp(session);
        checks.push({
          name: 'public_ip',
          status: 'pass',
          message: `Public IP: ${publicIp}`,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        checks.push({
          name: 'public_ip',
          status: 'fail',
          message: `Cannot determine public IP: ${msg}`,
        });
      }

      // Check 3: Port forwards
      logger.info('Checking port forwards...');
      try {
        const forwards = await listPortForwards(session);
        const ansibleForwards = forwards.filter((f) => f.via === 'Ansible' && f.enabled);
        checks.push({
          name: 'port_forwards',
          status: ansibleForwards.length > 0 ? 'pass' : 'warn',
          message:
            ansibleForwards.length > 0
              ? `${ansibleForwards.length} Ansible-managed port forward(s) active`
              : 'No Ansible-managed port forwards found',
          details: ansibleForwards
            .map((f) => `${f.externalPort}/${f.protocol} → ${f.internalIp}:${f.internalPort}`)
            .join(', '),
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        checks.push({
          name: 'port_forwards',
          status: 'fail',
          message: `Cannot list port forwards: ${msg}`,
        });
      }
    } finally {
      await routerLogout(session);
    }

    const hasFail = checks.some((c) => c.status === 'fail');
    const hasWarn = checks.some((c) => c.status === 'warn');
    const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

    logger.success(
      `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`,
    );

    return { status, checks };
  },
});
