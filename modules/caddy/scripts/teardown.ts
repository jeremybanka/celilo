/**
 * Caddy Teardown Hook (on_uninstall)
 *
 * Reverses the side-effects of setup-network.ts so a re-deploy lands in
 * a clean state, and so external state (firewall DNAT rules) doesn't
 * orphan. Runs BEFORE `terraform destroy` (per module-remove.ts ordering)
 * so the caddy host is still reachable for SSH-based cleanup; the
 * machine itself is then torn down by terraform.
 *
 * For container deploys (the common case), most of the cleanup work
 * here is redundant with the terraform destroy that follows — the LXC
 * is going away regardless. We do it anyway because:
 *   - Machine deploys keep the host around. Without explicit cleanup,
 *     a redeploy starts from caddy-with-old-config + stale certs.
 *   - The firewall rules live on a *different* host (the firewall
 *     machine) and DON'T get torn down by caddy's terraform destroy.
 *     Skipping unexposeService leaves orphan DNAT rules forever.
 *
 * All operations are best-effort. A teardown failure shouldn't block
 * `module remove`; it just logs and moves on.
 */

import { defineHook, execRunner, runAppCommand, serviceCtl } from '@celilo/capabilities';
import type { DeployedSystem, FirewallCapability, HookLogger, Runner } from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';

export interface CaddyTeardownDeps {
  config: CaddyConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { firewall?: FirewallCapability };
  /** Injectable runner for the primitives (tests pass a mock). */
  run?: Runner;
}

export async function caddyTeardown(deps: CaddyTeardownDeps): Promise<void> {
  const { systems, logger, capabilities, run = execRunner } = deps;

  // Caddy's own host (already CIDR-stripped). openspec/specs/module-systems-addressing/spec.md.
  const system = systems[0];
  const systemIp = system?.ipv4_address ?? '';

  // Reverse firewall.exposeService([80, 443]) from setup-network.ts.
  // The iptables module's unexposeService is idempotent — a missing rule
  // is logged but not fatal — so it's safe to call even if a previous
  // teardown attempt already cleared things.
  if (capabilities.firewall && systemIp) {
    try {
      await capabilities.firewall.unexposeService({
        internalIp: systemIp,
        ports: [80, 443],
      });
      logger.success(`Firewall rules removed for ${systemIp}:80,443`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Failed to unexpose service (continuing): ${msg}`);
    }
  } else if (!capabilities.firewall) {
    logger.warn('firewall capability not available; skipping DNAT cleanup');
  }

  // Best-effort host-side cleanup. Wrapped in try/catch with short SSH
  // timeouts so an unreachable caddy host (already destroyed, machine
  // off, etc.) doesn't wedge `module remove`. For container deploys,
  // terraform destroy after this hook nukes the LXC anyway; for machine
  // deploys, this leaves caddy stopped + state cleared.
  if (system) {
    // Best-effort: stop + disable the unit. A failure (host unreachable, unit
    // already gone) is logged, not fatal — teardown must never block
    // `module remove`. serviceCtl returns ok:false rather than throwing.
    const stop = serviceCtl(system, 'caddy', 'stop', run, { timeoutMs: 15_000 });
    serviceCtl(system, 'caddy', 'disable', run, { timeoutMs: 15_000 });
    if (stop.ok) {
      logger.info(`Stopped + disabled caddy service on ${systemIp}`);
    } else {
      logger.warn(`Failed to stop caddy service (continuing): ${stop.stderr || stop.stdout}`);
    }

    // escape-hatch: remove caddy's runtime Caddyfile, cert store and web roots
    // on teardown; no capability owns app state-file cleanup, and it's neither
    // desired-state nor a service action. Best-effort.
    //
    // /srv/www is included so a MACHINE deploy tears down to the same state a
    // CONTAINER deploy does — there, terraform destroy takes the LXC and the web
    // roots with it. Leaving them behind on machines made the two paths diverge:
    // a machine redeploy silently reused stale assets while a container redeploy
    // served 404s from directories that no longer existed. Either way the
    // consumers' route rows survive (they belong to the consumers), and the
    // provider-redeploy republish fan-out refills the roots.
    const clean = runAppCommand(
      system,
      'rm -rf /etc/caddy/Caddyfile /var/lib/caddy/.local/share/caddy/certificates /srv/www 2>/dev/null; true',
      run,
      { timeoutMs: 15_000 },
    );
    if (clean.ok) {
      logger.info(`Cleared Caddyfile, certificate store and web roots on ${systemIp}`);
    } else {
      logger.warn(`Failed to clean caddy state (continuing): ${clean.stderr || clean.stdout}`);
    }
  } else {
    logger.warn('No container IP configured; skipping host-side cleanup');
  }
}

export default defineHook<CaddyConfig, [], ['firewall'], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: [],
  optional: ['firewall'],
  handler: async ({ config, systems, logger, capabilities }) =>
    caddyTeardown({ config, systems, logger, capabilities }),
});
