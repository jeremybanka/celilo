/**
 * celilo-mgmt — on_install hook.
 *
 * Runs after the Ansible role has installed bun + @celilo/cli +
 * docker + terraform + the operator's SSH key on the target host.
 * What's left to do:
 *
 *   1. Apply the system config (subnets / DNS / SSH key) the
 *      operator chose at module-config time.
 *   2. Initialize / migrate the celilo DB at the configured path.
 *   3. Register the target host with itself as the management
 *      machine (so `celilo machine list` includes it from the
 *      get-go).
 *
 * Phase 1 of v2/MANAGEMENT_AS_NETAPP.md delegates the actual DB +
 * config work to the existing `celilo system init` command — that
 * keeps this commit small and lets Phase 2 do the proper migration
 * (port the prompts into manifest variables; replace the system-init
 * shellout with a typed API call). For now, on_install hands the
 * manifest-resolved variables to `celilo system init` as overrides.
 */

import { execSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { CeliloMgmtConfig } from '../celilo/types';

interface RunOptions {
  cwd?: string;
}

function runCelilo(args: string[], opts: RunOptions = {}): void {
  // `celilo` is on $PATH after the bun-global install in the
  // Ansible role. Inherit stdio so the operator sees the output
  // streaming during the deploy.
  execSync(`celilo ${args.join(' ')}`, {
    cwd: opts.cwd,
    stdio: 'inherit',
  });
}

export default defineHook<CeliloMgmtConfig, [], [], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: [],
  handler: async ({ config, logger }) => {
    logger.info('Initializing celilo management state');

    // The CELILO_DB_PATH env var is honored by every celilo
    // subprocess. Set it once, inherit downstream.
    process.env.CELILO_DB_PATH = config.db_path;

    // Apply the system configuration the operator chose at module-
    // config time. Phase 2 of v2/MANAGEMENT_AS_NETAPP.md introduced
    // `celilo system apply-config` as the headless write surface
    // intended for hook usage — no prompts, no operator-facing
    // framing, just writes the overrides to systemConfig. The
    // (legacy) `celilo system init --accept-defaults` delegates to
    // the same underlying plumbing but prints "next steps" guidance
    // that's noise inside a deploy.
    const overrides: string[] = [
      `network.dmz.subnet=${config.network_dmz_subnet}`,
      `network.app.subnet=${config.network_app_subnet}`,
      `network.secure.subnet=${config.network_secure_subnet}`,
      `network.internal.subnet=${config.network_internal_subnet}`,
      `dns.primary=${config.dns_primary}`,
      ...(config.dns_fallback ? [`dns.fallback=${config.dns_fallback}`] : []),
      `ssh.public_key=${config.ssh_public_key}`,
    ];
    logger.info('Writing system configuration via celilo system apply-config');
    runCelilo(['system', 'apply-config', ...overrides]);

    // Self-registration: the management box runs the celilo daemon
    // AGAINST itself, so it has to appear in its own machine pool.
    // We treat 127.0.0.1 as the canonical local IP for on-host
    // operations (Ansible playbooks targeting localhost connect
    // via local connection); the actual reachable IP is
    // config.target_ip and gets recorded as a fact via
    // `machine add`.
    //
    // Wrap the call: `machine add` errors when the host already
    // exists. That's expected on a re-deploy of celilo-mgmt — the
    // hook should be idempotent. Catch + log rather than fail.
    try {
      runCelilo([
        'machine',
        'add',
        '--hostname',
        config.hostname,
        '--ip',
        config.target_ip,
        '--ssh-user',
        config.ansible_user ?? 'root',
      ]);
      logger.info(`Registered ${config.hostname} (${config.target_ip}) as the management host`);
    } catch (err) {
      logger.info(
        `machine add returned non-zero (already registered?): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    logger.info('celilo-mgmt on_install complete');
    return { success: true };
  },
});
