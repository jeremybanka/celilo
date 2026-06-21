/**
 * on_install hook for the forgejo-runner module (v2/FORGEJO_RUNNER.md Phase B).
 *
 * By the time this runs, Ansible has already installed the forgejo-runner
 * binary, config, and (unstarted) systemd unit. Registration can't go through
 * Ansible: the infra path runs Ansible BEFORE on_install, and a hook's return
 * value can't reach an Ansible run that already finished. So registration —
 * which needs the token from source_forge, obtained in THIS process — happens
 * here: fetch the token, SSH into the LXC, run `forgejo-runner register`, then
 * start the daemon. Mirrors forgejo's own setup.ts, which configures OIDC over
 * SSH for the same reason.
 *
 * Idempotent: skips registration if the .runner state file already exists, and
 * always (re)starts the daemon so a re-deploy picks up a new binary/config.
 */
import { execSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { DeployedSystem, HookLogger, SourceForgeCapability } from '@celilo/capabilities';
import type { ForgejoRunnerConfig } from '../celilo/types';

const RUNNER_STATE_FILE = '/var/lib/forgejo-runner/.runner';
const RUNNER_BIN = '/usr/local/bin/forgejo-runner';
const RUNNER_CONFIG = '/etc/forgejo-runner/config.yaml';
const RUNNER_DIR = '/var/lib/forgejo-runner';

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

export interface RunnerSetupDeps {
  config: ForgejoRunnerConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { source_forge: SourceForgeCapability };
  run?: (cmd: string) => RunResult;
}

export async function runnerSetup(deps: RunnerSetupDeps): Promise<void> {
  const { config, logger, capabilities } = deps;
  const run = deps.run ?? defaultRun;

  const self = deps.systems[0];
  if (!self) {
    throw new Error('No deployed system found for forgejo-runner — check deploy');
  }
  const containerIp = self.ipv4_address;

  const forgeFqdn = config.forge_fqdn;
  if (!forgeFqdn) {
    throw new Error(
      'forge_fqdn did not resolve from the source_forge capability — is the forgejo server (which provides source_forge) deployed?',
    );
  }
  const instanceUrl = `https://${forgeFqdn}/`;

  const remote = (remoteCmd: string): RunResult =>
    run(`ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@${containerIp} "${remoteCmd}"`);

  // 0. Pin forge_fqdn -> caddy's dmz ingress IP in the LXC's /etc/hosts. The
  //    runner lives in the dmz; the shared resolver answers the firewall natIp
  //    for the public FQDN, which a dmz host can't route to (ISS-0095) — so
  //    `register` (and the daemon's subsequent polling) would hang. caddy
  //    serves the forge on its dmz IP in the same subnet. Mirrors forgejo's
  //    own idp_dmz_ip /etc/hosts pin. Must run BEFORE register, and persists
  //    so the long-running daemon resolves the forge correctly too.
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
      'forge_dmz_ip did not resolve from source_forge — registration may hang if the runner ' +
        'is in a zone that cannot route to the forge FQDN (ISS-0095). Is forgejo redeployed ' +
        'with the updated source_forge data block?',
    );
  }

  // 1. Obtain an org-scoped registration token (runs in this hook process;
  //    can't be plumbed back into the already-finished Ansible run).
  logger.info(`Requesting a runner registration token for org '${config.runner_org}'`);
  const { token } = await capabilities.source_forge.issue_runner_token({
    scope: 'org',
    owner: config.runner_org,
  });
  if (!token) {
    throw new Error('source_forge.issue_runner_token returned an empty token');
  }

  // 2. Register, unless the runner is already registered (.runner present).
  const state = remote(`test -f ${RUNNER_STATE_FILE} && echo PRESENT || echo ABSENT`);
  if (state.stdout.includes('PRESENT')) {
    logger.info(`Runner already registered (${RUNNER_STATE_FILE} present) — skipping register`);
  } else {
    logger.info(`Registering runner '${config.runner_name}' with ${instanceUrl}`);
    const registerCmd =
      `cd ${RUNNER_DIR} && sudo -u forgejo-runner ${RUNNER_BIN} register --no-interactive ` +
      `--config ${RUNNER_CONFIG} ` +
      `--instance ${shellQuote(instanceUrl)} ` +
      `--token ${shellQuote(token)} ` +
      `--name ${shellQuote(config.runner_name)} ` +
      `--labels ${shellQuote(config.labels)}`;
    const reg = remote(registerCmd);
    if (!reg.ok) {
      throw new Error(`forgejo-runner register failed: ${reg.stderr || reg.stdout}`);
    }
  }

  // 3. Enable + (re)start the daemon. restart covers both first-deploy start
  //    and re-deploys that changed the binary/config.
  logger.info('Enabling and starting the forgejo-runner daemon');
  const enable = remote('systemctl enable forgejo-runner.service');
  if (!enable.ok) {
    throw new Error(`Failed to enable forgejo-runner: ${enable.stderr || enable.stdout}`);
  }
  const restart = remote('systemctl restart forgejo-runner.service');
  if (!restart.ok) {
    throw new Error(`Failed to start forgejo-runner: ${restart.stderr || restart.stdout}`);
  }

  logger.success(
    `Runner '${config.runner_name}' registered against ${instanceUrl} and daemon started`,
  );
}

export default defineHook<ForgejoRunnerConfig, ['source_forge'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['source_forge'],
  optional: [],
  handler: async ({ config, systems, logger, capabilities }) =>
    runnerSetup({
      config,
      systems,
      logger,
      capabilities: { source_forge: capabilities.source_forge },
    }),
});
