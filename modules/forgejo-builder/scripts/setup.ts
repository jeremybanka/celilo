/**
 * on_install hook for the forgejo-builder module (FORGEJO_CI_PUBLISH.md Phase 2).
 *
 * The VM-based, Docker-capable sibling of forgejo-runner. By the time this runs,
 * Ansible has installed the act_runner binary + config + (unstarted) systemd unit
 * AND set up Docker (the builder's daemon user is in the `docker` group). As with
 * forgejo-runner, registration can't go through Ansible — the infra path runs
 * Ansible BEFORE on_install, and a hook's return value can't reach a finished
 * Ansible run — so it happens here: fetch the org token from source_forge, run
 * `act_runner register` on the VM (via the remote-ops primitives), then start the
 * daemon.
 *
 * Idempotent & self-healing: (re)registers when the .runner state file is
 * missing, when the caller passes `force=true`, OR when the existing
 * registration is STALE — the forge no longer honors it (e.g. after a forge
 * redeploy). `.runner` present is NOT proof the runner is online: act_runner
 * keeps the systemd unit `active` while retrying a rejected registration
 * forever, so celilo verifies against the daemon's own log before skipping.
 * Always (re)starts the daemon so a re-deploy picks up a new binary/config.
 *
 * Recover a stale runner with NO manual VM access:
 *   celilo hook run forgejo-builder on_install force=true
 *
 * This is a deliberate near-port of forgejo-runner's setup.ts — the register
 * flow is identical; only the paths/service/user are builder-specific and the
 * labels are multi-label (docker + native). Docker itself is set up by the
 * Ansible role, not here.
 */
import {
  buildRunnerTokenRequest,
  defineHook,
  describeRunnerScope,
  execRunner,
  probe,
  runAppCommand,
  runAppCommandWithSecret,
  serviceCtl,
  shellEscape,
  tailLog,
} from '@celilo/capabilities';
import type {
  DeployedSystem,
  HookLogger,
  RemoteTarget,
  Runner,
  SourceForgeCapability,
} from '@celilo/capabilities';
import type { ForgejoBuilderConfig } from '../celilo/types';

const RUNNER_STATE_FILE = '/var/lib/forgejo-builder/.runner';
const RUNNER_BIN = '/usr/local/bin/forgejo-runner';
const RUNNER_CONFIG = '/etc/forgejo-builder/config.yaml';
const RUNNER_DIR = '/var/lib/forgejo-builder';
const RUNNER_USER = 'forgejo-builder';
const RUNNER_SERVICE = 'forgejo-builder.service';

/**
 * Log fragments act_runner emits when the forge rejects THIS runner's
 * registration (stale UUID/token after a forge redeploy or registration lapse).
 * The daemon logs one of these and then retries forever while systemd stays
 * `active`, so their presence — not `is-active` — is what tells us the runner
 * is offline and must be re-minted.
 */
const STALE_REGISTRATION_MARKERS = [
  'unregistered in server',
  'runner not found',
  'invalid token',
  'token is invalid',
  'unauthenticated',
  'permissiondenied',
  'failed to declare',
];

/**
 * Report whether the forge is rejecting this runner's registration. The daemon
 * retries a rejected registration forever while systemd stays `active`, so we
 * scan the tail of its journal (a read-only on-box command via the
 * `tailLog` primitive) for a rejection marker rather than trust is-active.
 * Returns false (assume online) when no marker is found — the operator can still
 * force a re-register.
 */
export function registrationIsStale(target: RemoteTarget, service: string, run: Runner): boolean {
  const logs = tailLog({ target, unit: service, lines: 200, runner: run });
  const text = `${logs.stdout}\n${logs.stderr}`.toLowerCase();
  return STALE_REGISTRATION_MARKERS.some((marker) => text.includes(marker));
}

export interface BuilderSetupDeps {
  config: ForgejoBuilderConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { source_forge: SourceForgeCapability };
  run?: Runner;
  /** Force a fresh registration even if a (possibly stale) .runner is present. */
  force?: boolean;
}

export async function builderSetup(deps: BuilderSetupDeps): Promise<void> {
  const { config, logger, capabilities } = deps;
  const run = deps.run ?? execRunner;

  const self = deps.systems[0];
  if (!self) {
    throw new Error('No deployed system found for forgejo-builder — check deploy');
  }

  const forgeFqdn = config.forge_fqdn;
  if (!forgeFqdn) {
    throw new Error(
      'forge_fqdn did not resolve from the source_forge capability — is the forgejo server (which provides source_forge) deployed?',
    );
  }
  const instanceUrl = `https://${forgeFqdn}/`;

  // 1. Obtain a scoped registration token (runs in this hook process). The
  //    scope decides which repos this builder can ever claim jobs from — get it
  //    wrong and it comes up healthy and simply never claims them (celilo#627),
  //    so the request is validated before it is sent and logged in full after.
  const tokenRequest = buildRunnerTokenRequest({
    scope: config.runner_scope,
    owner: config.runner_owner,
    repo: config.runner_repo,
    // Told to the forge so it can attribute this runner to this module and
    // deregister it when the module is removed
    // (openspec/changes/consumer-removal-cleanup). It must be the SAME name
    // `forgejo-runner register --name` uses below, or the forge withdraws
    // nothing and reports success.
    runnerName: config.runner_name,
  });
  logger.info(
    `Requesting a runner registration token covering ${describeRunnerScope(tokenRequest)}`,
  );
  const { token } = await capabilities.source_forge.issue_runner_token(tokenRequest);
  if (!token) {
    throw new Error('source_forge.issue_runner_token returned an empty token');
  }

  // 2. (Re)register. A present .runner alone is NOT proof the runner is online:
  //    a forge redeploy / registration lapse leaves a STALE registration that
  //    the daemon retries forever (systemd stays 'active') while the forge
  //    ignores it. So register when .runner is absent, when forced, or when the
  //    existing registration is verified stale against the daemon's own log.
  const present = probe(
    self,
    {
      kind: 'command',
      command: `test -f ${RUNNER_STATE_FILE} && echo PRESENT || echo ABSENT`,
      expectStdoutIncludes: 'PRESENT',
    },
    run,
  ).healthy;

  let mustRegister = !present || deps.force === true;
  if (present && deps.force !== true && registrationIsStale(self, RUNNER_SERVICE, run)) {
    logger.warn(
      `Existing registration is stale — the forge is rejecting builder '${config.runner_name}'; re-registering`,
    );
    mustRegister = true;
  }

  if (!mustRegister) {
    logger.info(`Builder already registered and online (${RUNNER_STATE_FILE}) — skipping register`);
  } else {
    if (present) {
      // Clear the old state so act_runner mints a fresh registration; stop the
      // daemon first so it isn't holding the stale .runner open.
      logger.info(`Clearing stale registration (${RUNNER_STATE_FILE}) before re-registering`);
      serviceCtl(self, RUNNER_SERVICE, 'stop', run);
      // escape-hatch: deleting a runtime state file has no primitive.
      // `applyRenderedConfig` writes content and cannot remove, `probe` is
      // read-only by construction, and this module's Ansible role owns
      // install-time layout rather than a mid-hook re-registration reset.
      const reset = runAppCommand(self, `rm -f ${RUNNER_STATE_FILE}`, run);
      if (!reset.ok) {
        throw new Error(`Failed to clear ${RUNNER_STATE_FILE}: ${reset.stderr || reset.stdout}`);
      }
    }
    logger.info(`Registering builder '${config.runner_name}' with ${instanceUrl}`);
    // escape-hatch: act_runner registration is a one-shot CLI call with the org
    // token; no HTTP API exists for it and it's neither desired-state nor a
    // service action. The token rides stdin via runAppCommandWithSecret, so it
    // never lands on the ssh command line.
    const registerCmd = `cd ${RUNNER_DIR} && sudo -u ${RUNNER_USER} ${RUNNER_BIN} register --no-interactive --config ${RUNNER_CONFIG} --instance ${shellEscape(instanceUrl)} --token "$SECRET" --name ${shellEscape(config.runner_name)} --labels ${shellEscape(config.labels)}`;
    const reg = runAppCommandWithSecret(self, registerCmd, token, run);
    if (!reg.ok) {
      throw new Error(`act_runner register failed: ${reg.stderr || reg.stdout}`);
    }
  }

  // 3. Enable + (re)start the daemon (restart covers first deploy and re-deploys).
  logger.info('Enabling and starting the forgejo-builder daemon');
  const enable = serviceCtl(self, RUNNER_SERVICE, 'enable', run);
  if (!enable.ok) {
    throw new Error(`Failed to enable ${RUNNER_SERVICE}: ${enable.stderr || enable.stdout}`);
  }
  const restart = serviceCtl(self, RUNNER_SERVICE, 'restart', run);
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
  handler: async (ctx) => {
    const { config, systems, logger, capabilities } = ctx;
    // `force` arrives as a dynamic hook input, e.g.
    //   celilo hook run forgejo-builder on_install force=true
    const force = ctx.force === true || ctx.force === 'true';
    return builderSetup({
      config,
      systems,
      logger,
      capabilities: { source_forge: capabilities.source_forge },
      force,
    });
  },
});
