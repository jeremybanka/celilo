/**
 * on_install hook for the forgejo-builder module (FORGEJO_CI_PUBLISH.md Phase 2).
 *
 * The VM-based, Docker-capable sibling of forgejo-runner. By the time this runs,
 * Ansible has installed the act_runner binary + config + (unstarted) systemd unit
 * AND set up Docker (the builder's daemon user is in the `docker` group). As with
 * forgejo-runner, registration can't go through Ansible — the infra path runs
 * Ansible BEFORE on_install, and a hook's return value can't reach a finished
 * Ansible run — so it happens here: fetch the org token from source_forge, SSH into
 * the VM, run `act_runner register`, then start the daemon.
 *
 * Idempotent: skips registration if the .runner state file already exists, and
 * always (re)starts the daemon so a re-deploy picks up a new binary/config.
 *
 * This is a deliberate near-port of forgejo-runner's setup.ts — the register
 * flow is identical; only the paths/service/user are builder-specific and the
 * labels are multi-label (docker + native). Docker itself is set up by the
 * Ansible role, not here.
 */
import { execSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { DeployedSystem, HookLogger, SourceForgeCapability } from '@celilo/capabilities';
import type { ForgejoBuilderConfig } from '../celilo/types';

const RUNNER_STATE_FILE = '/var/lib/forgejo-builder/.runner';
const RUNNER_BIN = '/usr/local/bin/forgejo-runner';
const RUNNER_CONFIG = '/etc/forgejo-builder/config.yaml';
const RUNNER_DIR = '/var/lib/forgejo-builder';
const RUNNER_USER = 'forgejo-builder';
const RUNNER_SERVICE = 'forgejo-builder.service';

/** Single-quote a value for safe interpolation inside the remote shell command. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

type RunResult = { stdout: string; stderr: string; ok: boolean };

function defaultRun(cmd: string): RunResult {
  try {
    const stdout = execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
    return { stdout, stderr: '', ok: true };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? e.message ?? String(err), ok: false };
  }
}

export interface BuilderSetupDeps {
  config: ForgejoBuilderConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { source_forge: SourceForgeCapability };
  run?: (cmd: string) => RunResult;
}

export async function builderSetup(deps: BuilderSetupDeps): Promise<void> {
  const { config, logger, capabilities } = deps;
  const run = deps.run ?? defaultRun;

  const self = deps.systems[0];
  if (!self) {
    throw new Error('No deployed system found for forgejo-builder — check deploy');
  }
  const vmIp = self.ipv4_address;

  const forgeFqdn = config.forge_fqdn;
  if (!forgeFqdn) {
    throw new Error(
      'forge_fqdn did not resolve from the source_forge capability — is the forgejo server (which provides source_forge) deployed?',
    );
  }
  const instanceUrl = `https://${forgeFqdn}/`;

  const remote = (remoteCmd: string): RunResult =>
    run(`ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@${vmIp} "${remoteCmd}"`);

  // 0. Pin forge_fqdn -> caddy's dmz ingress IP in the VM's /etc/hosts. The
  //    builder lives in the dmz; the shared resolver answers the firewall natIp
  //    for the public FQDN, which a dmz host can't route to (ISS-0095) — so
  //    `register` (and the daemon's polling) would hang. Mirrors forgejo-runner's
  //    pin. Must run BEFORE register, and persists for the long-running daemon.
  const forgeDmzIp = config.forge_dmz_ip;
  if (forgeDmzIp) {
    logger.info(`Pinning ${forgeFqdn} -> ${forgeDmzIp} (caddy dmz ingress) in /etc/hosts`);
    const hostsLine = `${forgeDmzIp} ${forgeFqdn}`;
    const pin = remote(
      `grep -qF ${shellQuote(hostsLine)} /etc/hosts || echo ${shellQuote(hostsLine)} >> /etc/hosts`,
    );
    if (!pin.ok) {
      throw new Error(`Failed to pin ${forgeFqdn} in /etc/hosts: ${pin.stderr || pin.stdout}`);
    }
  } else {
    logger.warn(
      'forge_dmz_ip did not resolve from source_forge — registration may hang if the builder ' +
        'cannot route to the forge FQDN (ISS-0095). Is forgejo redeployed with the updated ' +
        'source_forge data block?',
    );
  }

  // 1. Obtain an org-scoped registration token (runs in this hook process).
  logger.info(`Requesting a runner registration token for org '${config.runner_org}'`);
  const { token } = await capabilities.source_forge.issue_runner_token({
    scope: 'org',
    owner: config.runner_org,
  });
  if (!token) {
    throw new Error('source_forge.issue_runner_token returned an empty token');
  }

  // 2. Register, unless already registered (.runner present).
  const state = remote(`test -f ${RUNNER_STATE_FILE} && echo PRESENT || echo ABSENT`);
  if (state.stdout.includes('PRESENT')) {
    logger.info(`Builder already registered (${RUNNER_STATE_FILE} present) — skipping register`);
  } else {
    logger.info(`Registering builder '${config.runner_name}' with ${instanceUrl}`);
    const registerCmd =
      `cd ${RUNNER_DIR} && sudo -u ${RUNNER_USER} ${RUNNER_BIN} register --no-interactive ` +
      `--config ${RUNNER_CONFIG} ` +
      `--instance ${shellQuote(instanceUrl)} ` +
      `--token ${shellQuote(token)} ` +
      `--name ${shellQuote(config.runner_name)} ` +
      `--labels ${shellQuote(config.labels)}`;
    const reg = remote(registerCmd);
    if (!reg.ok) {
      throw new Error(`act_runner register failed: ${reg.stderr || reg.stdout}`);
    }
  }

  // 3. Enable + (re)start the daemon (restart covers first deploy and re-deploys).
  logger.info('Enabling and starting the forgejo-builder daemon');
  const enable = remote(`systemctl enable ${RUNNER_SERVICE}`);
  if (!enable.ok) {
    throw new Error(`Failed to enable ${RUNNER_SERVICE}: ${enable.stderr || enable.stdout}`);
  }
  const restart = remote(`systemctl restart ${RUNNER_SERVICE}`);
  if (!restart.ok) {
    throw new Error(`Failed to start ${RUNNER_SERVICE}: ${restart.stderr || restart.stdout}`);
  }

  logger.success(
    `Builder '${config.runner_name}' registered against ${instanceUrl} and daemon started`,
  );
}

export default defineHook<ForgejoBuilderConfig, ['source_forge'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['source_forge'],
  optional: [],
  handler: async ({ config, systems, logger, capabilities }) =>
    builderSetup({
      config,
      systems,
      logger,
      capabilities: { source_forge: capabilities.source_forge },
    }),
});
