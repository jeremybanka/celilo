/**
 * wireguard-manager — health_check.
 *
 * Answers the question an operator actually has, which is not "is the process
 * up" but "can someone enroll, and is what the app believes still what the
 * tunnel carries". Those are different failures with different fixes, so they
 * are separate checks.
 *
 * The convergence check deliberately reports DRIFT rather than repairing it.
 * Repair is `reconcile_clients`' job, on a timer; a health check that silently
 * fixed things would make the timer's failure invisible.
 */

import { defineHook } from '@celilo/capabilities';
import type { ControlPlaneVpnCapability, DeployedSystem, HookLogger } from '@celilo/capabilities';
import type { WireguardManagerConfig } from '../celilo/types';
import { createAppClient } from './app-client';

export interface HealthCheckResult {
  status: 'healthy' | 'unhealthy';
  checks: Array<{ name: string; status: 'pass' | 'fail'; message: string }>;
}

export interface ManagerHealthDeps {
  config: WireguardManagerConfig;
  systems: DeployedSystem[];
  secrets: Record<string, string>;
  logger: HookLogger;
  vpn: ControlPlaneVpnCapability;
  createClient?: typeof createAppClient;
}

export async function managerHealthCheck(deps: ManagerHealthDeps): Promise<HealthCheckResult> {
  const { config, systems, secrets, vpn, createClient = createAppClient } = deps;
  const checks: HealthCheckResult['checks'] = [];

  const system = systems[0];
  if (!system) {
    return {
      status: 'unhealthy',
      checks: [
        {
          name: 'system',
          status: 'fail',
          message: 'No deployed system — there is nothing serving the enrollment UI.',
        },
      ],
    };
  }

  // 1. Can the app be reached AND does the reconcile credential still work?
  //    Folded into one check because they fail as one thing from an operator's
  //    point of view: enrollments stop being provisioned either way.
  const token = secrets.reconcile_token;
  if (!token) {
    checks.push({
      name: 'reconcile_token',
      status: 'fail',
      message:
        'No `reconcile_token` secret. Enrollments will never be provisioned. Redeploy to regenerate it.',
    });
    return { status: 'unhealthy', checks };
  }

  const client = createClient({
    baseUrl: `http://${system.ipv4_address}:${config.app_port}`,
    token,
    fetch: globalThis.fetch,
  });
  const app = await client.readDevices();

  if (app.status !== 'read') {
    checks.push({
      name: 'app_reachable',
      status: 'fail',
      message: `The app did not answer: ${app.reason}. Nobody can enroll, and existing peers are unaffected.`,
    });
    return { status: 'unhealthy', checks };
  }

  checks.push({
    name: 'app_reachable',
    status: 'pass',
    message: `App answering on :${config.app_port} with ${app.active.length} active device(s)`,
  });

  // 2. Has the tunnel actually got what the app thinks it has?
  //    Drift here means the timer is not running, or is failing every tick.
  const registered = await vpn.listClients();
  const registeredKeys = new Set(registered.map((c) => c.publicKey));
  const tombstonedKeys = new Set(app.tombstones.map((d) => d.publicKey));

  const awaitingProvision = app.active.filter(
    (d) => !registeredKeys.has(d.publicKey) && !tombstonedKeys.has(d.publicKey),
  );
  const awaitingRevocation = registered.filter((c) => tombstonedKeys.has(c.publicKey));

  const converged = awaitingProvision.length === 0 && awaitingRevocation.length === 0;
  checks.push({
    name: 'converged',
    status: converged ? 'pass' : 'fail',
    message: converged
      ? `Tunnel carries exactly the ${registered.length} client(s) the app expects`
      : `${awaitingProvision.length} device(s) awaiting provision and ${awaitingRevocation.length} awaiting revocation. A revoked device still has fleet-wide reach until this clears — run \`celilo module run-hook wireguard-manager reconcile_clients\` for an urgent one, then check why the timer is not converging.`,
  });

  // 3. Is the pool the app allocates from still the pool the provider reserved?
  //    A mismatch means every future allocation is rejected at registration —
  //    a failure that otherwise only shows up one user at a time.
  const endpoint = await vpn.getEndpoint();
  const poolMatches = endpoint.clientPool === config.client_pool;
  checks.push({
    name: 'client_pool',
    status: poolMatches ? 'pass' : 'fail',
    message: poolMatches
      ? `Allocating from ${endpoint.clientPool}`
      : `The app allocates from ${config.client_pool} but the provider now reserves ${endpoint.clientPool}. Every new enrollment will be rejected. Re-run \`celilo module deploy wireguard-manager\` to pick up the current pool.`,
  });

  const failed = checks.filter((c) => c.status === 'fail').length;
  return { status: failed === 0 ? 'healthy' : 'unhealthy', checks };
}

export default defineHook<WireguardManagerConfig, ['control_plane_vpn'], [], 'health_check'>({
  hook: 'health_check',
  requires: ['control_plane_vpn'],
  handler: async ({ config, systems, secrets, logger, capabilities }) =>
    managerHealthCheck({
      config,
      systems,
      secrets,
      logger,
      vpn: capabilities.control_plane_vpn,
    }),
});
