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

import { execSync } from 'node:child_process';
import { defineHook, shellEscape } from '@celilo/capabilities';
import type { DeployedSystem, FirewallCapability, HookLogger } from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';

/**
 * Single seam for SSH'd operations on the caddy host. Mirrors
 * setup-network.ts's RemoteExec so unit tests can stub the side effects.
 */
export interface RemoteExec {
  /** Stop and disable the caddy systemd service. Best-effort. */
  stopCaddy: (host: string) => void;
  /** Remove the runtime Caddyfile and any obtained certs. Best-effort. */
  cleanCaddyState: (host: string) => void;
}

export const defaultRemoteExec: RemoteExec = {
  // stdio:'pipe' on both calls so ssh's "Warning: Permanently added ..."
  // and any systemctl chatter don't leak into the teardown output.
  stopCaddy(host) {
    execSync(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${host} ${shellEscape(
        'systemctl stop caddy 2>/dev/null; systemctl disable caddy 2>/dev/null; true',
      )}`,
      { timeout: 15_000, stdio: 'pipe' },
    );
  },
  cleanCaddyState(host) {
    execSync(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${host} ${shellEscape(
        'rm -rf /etc/caddy/Caddyfile /var/lib/caddy/.local/share/caddy/certificates 2>/dev/null; true',
      )}`,
      { timeout: 15_000, stdio: 'pipe' },
    );
  },
};

export interface CaddyTeardownDeps {
  config: CaddyConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { firewall?: FirewallCapability };
  /** Seam for SSH side effects. Defaults to real shell-outs. */
  remoteExec?: RemoteExec;
}

export async function caddyTeardown(deps: CaddyTeardownDeps): Promise<void> {
  const { systems, logger, capabilities, remoteExec = defaultRemoteExec } = deps;

  // Caddy's own host (already CIDR-stripped). v2/MODULE_SYSTEMS_ADDRESSING.md.
  const containerIp = systems[0]?.ipv4_address ?? '';

  // Reverse firewall.exposeService([80, 443]) from setup-network.ts.
  // The iptables module's unexposeService is idempotent — a missing rule
  // is logged but not fatal — so it's safe to call even if a previous
  // teardown attempt already cleared things.
  if (capabilities.firewall && containerIp) {
    try {
      await capabilities.firewall.unexposeService({
        internalIp: containerIp,
        ports: [80, 443],
      });
      logger.success(`Firewall rules removed for ${containerIp}:80,443`);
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
  if (containerIp) {
    try {
      remoteExec.stopCaddy(containerIp);
      logger.info(`Stopped caddy service on ${containerIp}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Failed to stop caddy service (continuing): ${msg}`);
    }
    try {
      remoteExec.cleanCaddyState(containerIp);
      logger.info(`Cleared Caddyfile + certificate store on ${containerIp}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Failed to clean caddy state (continuing): ${msg}`);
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
