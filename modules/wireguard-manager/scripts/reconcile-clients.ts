/**
 * wireguard-manager — reconcile_clients.
 *
 * Runs on a timer (D12). Reads the app's device list, compares it to what the
 * provider actually carries, and closes the gap. The interval IS the window in
 * which a revoked device still has access, which is why it is short and why the
 * UI says so.
 *
 * The two guards from design D6 are both load-bearing here, and neither is a
 * check written in this file:
 *
 *   GUARD 1 is in the TYPES. `planReconcile` accepts only the `read` variant,
 *   so an unreadable poll cannot reach it. Every failure mode in `app-client`
 *   returns `unreadable` — including an HTTP 200 carrying an HTML error page,
 *   the case that would otherwise look exactly like "the fleet has no devices".
 *
 *   GUARD 2 is that revocation is TOMBSTONE-DRIVEN. A device is revoked because
 *   the app says it was revoked, never because it is absent from a list. A
 *   short list therefore cannot revoke anyone; it can only fail to register.
 *
 * Together they mean the worst a broken poll can do is nothing.
 */

import { defineHook } from '@celilo/capabilities';
import type { ControlPlaneVpnCapability, DeployedSystem, HookLogger } from '@celilo/capabilities';
import type { WireguardManagerConfig } from '../celilo/types';
import { createAppClient } from './app-client';
import { contradictions, planReconcile } from './reconcile-plan';

export interface ReconcileDeps {
  config: WireguardManagerConfig;
  systems: DeployedSystem[];
  secrets: Record<string, string>;
  logger: HookLogger;
  vpn: ControlPlaneVpnCapability;
  /** Injected in tests; defaults to the real HTTP client against the app. */
  createClient?: typeof createAppClient;
}

export interface ReconcileOutcome {
  registered: number;
  revoked: number;
  orphans: number;
  /** Set when the app could not be read — nothing was changed. */
  skipped?: string;
}

export async function reconcileClients(deps: ReconcileDeps): Promise<ReconcileOutcome> {
  const { config, systems, secrets, logger, vpn, createClient = createAppClient } = deps;

  const system = systems[0];
  if (!system) {
    throw new Error(
      'wireguard-manager: reconcile_clients ran with no deployed system. There is no app to poll.',
    );
  }

  const token = secrets.reconcile_token;
  if (!token) {
    throw new Error(
      'wireguard-manager: no `reconcile_token` secret, so the app cannot be polled and no device will ever be provisioned or revoked. Re-run `celilo module deploy wireguard-manager` to regenerate it.',
    );
  }

  // Spoken to directly rather than through the private reverse proxy: this is a
  // machine-to-machine call that must keep working while the ingress is being
  // reconfigured, and routing it through the proxy would make every enrollment
  // depend on the proxy's health as well as the app's.
  const client = createClient({
    baseUrl: `http://${system.ipv4_address}:${config.app_port}`,
    token,
    fetch: globalThis.fetch,
  });

  const app = await client.readDevices();
  if (app.status !== 'read') {
    // Deliberately not an error. An app that is restarting, mid-deploy, or
    // briefly unreachable is an ordinary state on a 1-minute timer, and failing
    // the hook would turn it into a stream of alerts. Nothing was changed, and
    // the next tick tries again.
    logger.warn(`Could not read the app, so nothing was reconciled: ${app.reason}`);
    return { registered: 0, revoked: 0, orphans: 0, skipped: app.reason };
  }

  for (const device of contradictions(app)) {
    logger.warn(
      `Device ${device.id} (${device.label}) is listed as BOTH active and revoked; treating it as revoked. This is an app-side bug worth reporting.`,
    );
  }

  const registered = await vpn.listClients();
  const plan = planReconcile(app, registered);

  let registeredCount = 0;
  for (const device of plan.toRegister) {
    try {
      await vpn.registerClient({
        publicKey: device.publicKey,
        address: device.address,
        label: device.label,
      });
      await client.reportState(device.id, 'provisioned');
      registeredCount += 1;
      logger.info(`Registered ${device.label} (${device.address})`);
    } catch (cause) {
      // One device's failure must not abandon the rest of the batch: a single
      // bad address would otherwise block every other enrollment indefinitely.
      const reason = cause instanceof Error ? cause.message : String(cause);
      await client.reportState(device.id, 'failed', reason);
      logger.warn(`Could not register ${device.label}: ${reason}`);
    }
  }

  let revokedCount = 0;
  for (const client_ of plan.toRevoke) {
    try {
      await vpn.revokeClient({ publicKey: client_.publicKey });
      revokedCount += 1;
      logger.info(`Revoked ${client_.label} (${client_.address})`);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      logger.warn(`Could not revoke ${client_.label}: ${reason}`);
    }
  }

  if (plan.orphans.length > 0) {
    // Reported, never revoked — see ReconcilePlan.orphans. Silence here would
    // be indistinguishable from agreement.
    logger.warn(
      `${plan.orphans.length} peer(s) on the tunnel are unknown to the app and NOT tombstoned, so they were left alone: ${plan.orphans
        .map((o) => `${o.label} (${o.address})`)
        .join(', ')}`,
    );
  }

  return {
    registered: registeredCount,
    revoked: revokedCount,
    orphans: plan.orphans.length,
  };
}

export default defineHook<WireguardManagerConfig, ['control_plane_vpn'], [], 'reconcile_clients'>({
  hook: 'reconcile_clients',
  requires: ['control_plane_vpn'],
  handler: async ({ config, systems, secrets, logger, capabilities }) => {
    // The outcome is returned for tests and callers, not for the hook contract,
    // which is void — so it is deliberately dropped here rather than leaked
    // into a shape the framework does not read.
    await reconcileClients({
      config,
      systems,
      secrets,
      logger,
      vpn: capabilities.control_plane_vpn,
    });
  },
});
