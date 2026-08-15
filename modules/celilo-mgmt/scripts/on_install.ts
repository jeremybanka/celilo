/**
 * celilo-mgmt — on_install hook.
 *
 * Runs after the Ansible role has installed bun + @celilo/cli + docker +
 * terraform on the management box. Remaining work, per
 * openspec/specs/progressive-zone-disclosure/spec.md (progressive zone disclosure):
 *
 *   1. DISCOVER the `internal` network (subnet + gateway) from the box's
 *      primary interface, and DNS resolvers from the host's resolver
 *      config. Write them to system config. dmz/app/secure subnets are
 *      NOT set here — they appear only when a firewall module is deployed.
 *   2. GENERATE celilo's fleet SSH keypair (if absent) under the celilo
 *      state dir and record its public half as `ssh.public_key`. celilo
 *      uses this key to reach managed machines; the operator authorizes
 *      the public half on those targets.
 *   3. Initialize celilo state (apply-config writes the discovered values
 *      + the init sentinel) and self-register the management host in its
 *      own machine pool.
 *
 * Note: network/DNS addressing is no longer seeded with defaults, and
 * none of it is a module variable — so celilo-mgmt's deploy interview is
 * empty and the deploy runs non-interactively.
 */

import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { defineHook } from '@celilo/capabilities';
import type { CeliloMgmtConfig } from '../celilo/types';
import { discoverDns, ensureFleetKey } from './discovery';
import { DISPATCHER_REMEDIATION, waitForDispatcher } from './dispatcher-liveness';

/**
 * Run the celilo CLI with argv passed directly (no shell). This matters
 * for `apply-config`: the SSH public key contains spaces, which a shell
 * command string would word-split into broken args.
 */
function runCelilo(args: string[]): void {
  execFileSync('celilo', args, { stdio: 'inherit' });
}

export default defineHook<CeliloMgmtConfig, [], [], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: [],
  handler: async ({ config, systems, logger }) => {
    logger.info('Initializing celilo management state');

    // The management box's own deployed system (openspec/specs/module-systems-addressing/spec.md).
    // celilo-mgmt deploys exactly one host — itself — so there is exactly one.
    const self = systems[0];
    if (!self) {
      throw new Error(
        'celilo-mgmt on_install: no deployed system was recorded for the management host. ' +
          'Deploy should have populated module_systems before on_install ran.',
      );
    }

    // The CELILO_DB_PATH env var is honored by every celilo subprocess.
    process.env.CELILO_DB_PATH = config.db_path;
    const stateDir = dirname(config.db_path);

    // DNS + the fleet key. The NETWORK is celilo's own to discover and record —
    // this module asks for it by name rather than parsing `ip route` and writing
    // the answer itself
    // (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
    // `system apply-config` refuses network.* keys outright now, so this is not
    // a convention the module is asked to honour; it is the only path open to it.
    const dns = discoverDns();
    const sshPublicKey = ensureFleetKey(stateDir);

    logger.info(`Discovered dns.primary=${dns.primary}, dns.fallback=${dns.fallback}`);
    logger.info('Writing discovered system configuration via celilo system apply-config');
    runCelilo([
      'system',
      'apply-config',
      `dns.primary=${dns.primary}`,
      `dns.fallback=${dns.fallback}`,
      `ssh.public_key=${sshPublicKey}`,
    ]);

    // Idempotent and non-destructive on celilo's side: it never overwrites
    // addressing already set, so a redeploy cannot clobber an operator's value
    // (issue #300, which this module used to guard by hand).
    logger.info('Asking celilo to record the network this box sits on');
    runCelilo(['system', 'discover-network']);

    logger.success(
      `celilo fleet SSH key — add this public key to machines celilo will manage:\n${sshPublicKey}`,
    );

    // Self-registration: the management box runs the daemon against
    // itself, so it must appear in its own machine pool. Idempotent —
    // `machine add` errors if the host already exists (expected on
    // re-deploy); catch + log rather than fail.
    try {
      // `machine add` has no --hostname flag (hostname is auto-detected
      // over SSH); the IP is passed as --ip and the ssh key is read from
      // system config (ssh.public_key, set above). Passing --hostname
      // makes the command fail with "Unknown flag".
      runCelilo([
        'machine',
        'add',
        '--ip',
        self.ipv4_address,
        '--ssh-user',
        config.ansible_user ?? 'root',
      ]);
      logger.info(`Registered ${self.hostname} (${self.ipv4_address}) as the management host`);
    } catch (err) {
      logger.info(
        `machine add returned non-zero (already registered?): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // Dispatcher liveness gate (ISS-0086). The Ansible role started a
    // dispatcher earlier in this same deploy via whichever supervisor the
    // box has: a systemd unit, a launchd LaunchDaemon, or — on an init-less
    // box (containers/dev) — a detached `celilo events run`. Either way: a
    // management plane without a dispatcher is broken — fail the install,
    // don't whisper.
    logger.info('Verifying the event-bus dispatcher is running');
    const dispatcherStatus = await waitForDispatcher();
    if (dispatcherStatus === 'no_dispatcher') {
      throw new Error(`celilo-mgmt on_install: ${DISPATCHER_REMEDIATION}`);
    }
    logger.info(`Event-bus dispatcher is live (status: ${dispatcherStatus})`);

    logger.info('celilo-mgmt on_install complete');
    return { success: true };
  },
});
