/**
 * GreenWave Router Health Check
 *
 * Verifies:
 * 1. Router is accessible
 * 2. Can authenticate
 * 3. Port forwards are active
 * 4. Public IP is reachable
 */

import { defineHook } from '@celilo/capabilities';
import type { Fetcher, HealthCheckItem, HealthCheckOutput, HookLogger } from '@celilo/capabilities';
import type { GreenwaveConfig } from '../celilo/types';
import { type PortForwardRecord, getRegisteredForwards } from './port-forward-registry';
import {
  type RouterPortForward,
  getPublicIp,
  listPortForwards,
  routerLogin,
  routerLogout,
} from './router-api';

interface GreenwaveSecrets {
  router_username: string;
  router_password: string;
  [key: string]: string;
}

export interface GreenwaveHealthDeps {
  fetchImpl: Fetcher;
  config: GreenwaveConfig;
  secrets: GreenwaveSecrets;
  logger: HookLogger;
  /** Override for tests — defaults to reading the real registry file. */
  getExpectedForwards?: () => PortForwardRecord[];
}

export function diffPortForwards(
  expected: PortForwardRecord[],
  actual: RouterPortForward[],
): PortForwardRecord[] {
  const active = actual.filter((f) => f.enabled);
  return expected.filter(
    (reg) =>
      !active.some(
        (act) =>
          act.externalPort === reg.externalPort &&
          act.protocol === reg.protocol &&
          act.internalIp === reg.internalIp,
      ),
  );
}

export async function greenwaveHealthCheck(deps: GreenwaveHealthDeps): Promise<HealthCheckOutput> {
  const { fetchImpl, config, secrets, logger } = deps;
  const getExpected = deps.getExpectedForwards ?? getRegisteredForwards;
  const checks: HealthCheckItem[] = [];

  logger.info(`Checking router at ${config.router_ip}...`);
  let session: Awaited<ReturnType<typeof routerLogin>>;
  try {
    session = await routerLogin(
      config.router_ip,
      secrets.router_username,
      secrets.router_password,
      fetchImpl,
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
    logger.info('Checking public IP...');
    try {
      const publicIp = await getPublicIp(session);
      checks.push({ name: 'public_ip', status: 'pass', message: `Public IP: ${publicIp}` });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      checks.push({
        name: 'public_ip',
        status: 'fail',
        message: `Cannot determine public IP: ${msg}`,
      });
    }

    logger.info('Checking port forwards...');
    try {
      const actualForwards = await listPortForwards(session);
      const expected = getExpected();

      if (expected.length === 0) {
        checks.push({
          name: 'port_forwards',
          status: 'pass',
          message: 'No port forwards registered yet',
        });
      } else {
        const missing = diffPortForwards(expected, actualForwards);

        if (missing.length === 0) {
          checks.push({
            name: 'port_forwards',
            status: 'pass',
            message: `All ${expected.length} registered port forward(s) active`,
            details: expected
              .map((f) => `${f.externalPort}/${f.protocol} → ${f.internalIp}:${f.internalPort}`)
              .join(', '),
          });
        } else {
          checks.push({
            name: 'port_forwards',
            status: 'fail',
            message: `${missing.length} of ${expected.length} registered port forward(s) missing from router`,
            details: missing
              .map(
                (f) =>
                  `${f.externalPort}/${f.protocol} → ${f.internalIp}:${f.internalPort} (${f.description})`,
              )
              .join(', '),
          });
        }
      }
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

  const summary = `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`;
  if (status === 'healthy') logger.success(summary);
  else if (status === 'degraded') logger.warn(summary);
  else logger.error(summary);

  return { status, checks };
}

export default defineHook<GreenwaveConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, secrets, logger }) =>
    greenwaveHealthCheck({
      fetchImpl: fetch,
      config,
      secrets: secrets as GreenwaveSecrets,
      logger,
    }),
});
