/**
 * wireguard-manager — on_install.
 *
 * Wires three capabilities into one running app:
 *
 *   control_plane_vpn  where the tunnel is, and which addresses this app may
 *                      hand out. Read LIVE via getEndpoint() and copied into
 *                      this module's own config so Ansible has something to
 *                      render.
 *   idp                who may enroll. D9: enrollment grants fleet-wide reach,
 *                      so the application is gated on an administrator group
 *                      rather than "any account that can sign in".
 *   private_web        how the UI is reached. Never public_web — see D10 and
 *                      the manifest's `requires` comment.
 *
 * The hook runs AFTER Ansible has rendered the service's env file, so anything
 * discovered here is converged as a systemd drop-in and the unit restarted.
 * Same shape celilo-registry uses for its OIDC wiring.
 */

import { execFileSync, execSync } from 'node:child_process';
import {
  applyRenderedConfig,
  defineHook,
  execRunner,
  probe,
  shellEscape,
  waitFor,
} from '@celilo/capabilities';
import type {
  ControlPlaneVpnCapability,
  DeployedSystem,
  HookLogger,
  IdpCapability,
  PrivateWebCapability,
  Runner,
} from '@celilo/capabilities';
import type { WireguardManagerConfig } from '../celilo/types';

/** OIDC client name, and thus the authentik application slug. */
const OIDC_CLIENT_NAME = 'wireguard-manager';
/** systemd unit the drop-in env file feeds. */
const MANAGER_UNIT = 'wireguard-manager';
/** Second EnvironmentFile the unit loads (see service.j2). */
const DISCOVERED_ENV_PATH = '/etc/wireguard-manager-discovered.env';
/** Where the app reads the internal CA bundle it offers alongside a config (D10). */
const CA_BUNDLE_PATH = '/var/lib/wireguard-manager/internal-ca.crt';
/**
 * Where the idp sends a browser back to. Must match `AUTH_CALLBACK` in
 * `server/src/api.ts` — the app serves this path, and the idp refuses any
 * redirect it was not registered with, so a drift between the two surfaces as
 * `invalid redirect_uri` at login and nowhere earlier.
 */
const AUTH_CALLBACK_PATH = '/auth/callback';
/**
 * The account the e2e login gate signs in as (design D7).
 *
 * Real, not a fixture: the gate drives a browser all the way through authentik
 * with this account's password, which is the only way to observe that a person
 * can actually log in. It is a member of the enrollment group like anyone else.
 */
const SMOKE_USER = 'smoketest_bot';

const CONVERGE_TIMEOUT_MS = 30_000;

/**
 * Copy the tunnel's live parameters into this module's own config.
 *
 * THROWS rather than warning. These three values are what let the app render a
 * client config at all: without them it starts, serves a UI, generates a
 * keypair, and hands the user a file that connects to nothing. A
 * warn-and-continue would report a successful deploy over exactly that.
 *
 * The keys are literals rather than a loop over a list, on purpose. The gate
 * that checks a module only writes keys its manifest declares
 * (`test-integration/module/module-writes-declared-config-keys.test.ts`) reads
 * this argv shape out of the source and cannot follow an indirection — a loop
 * would make all three writes invisible to it.
 */
function realPersistTunnelParameters(params: {
  endpoint: string;
  serverPublicKey: string;
  clientPool: string;
}): void {
  execFileSync('celilo', [
    'module',
    'config',
    'set',
    'wireguard-manager',
    'vpn_endpoint',
    params.endpoint,
  ]);
  execFileSync('celilo', [
    'module',
    'config',
    'set',
    'wireguard-manager',
    'vpn_server_public_key',
    params.serverPublicKey,
  ]);
  execFileSync('celilo', [
    'module',
    'config',
    'set',
    'wireguard-manager',
    'client_pool',
    params.clientPool,
  ]);
}

export interface ManagerSetupDeps {
  config: WireguardManagerConfig;
  secrets: Record<string, string>;
  systems: DeployedSystem[];
  logger: HookLogger;
  vpn: ControlPlaneVpnCapability;
  idp: IdpCapability;
  privateWeb: PrivateWebCapability;
  setSecret: (name: string, value: string) => Promise<void>;
  persistTunnelParameters?: (params: {
    endpoint: string;
    serverPublicKey: string;
    clientPool: string;
  }) => void;
  run?: Runner;
}

/** The FQDN the enrollment UI is served on. Internal DNS only — never published. */
export function managerFqdn(config: WireguardManagerConfig): string {
  return `${config.hostname}.${config.domain}`;
}

export async function managerSetup(deps: ManagerSetupDeps): Promise<void> {
  const {
    config,
    secrets,
    systems,
    logger,
    vpn,
    idp,
    privateWeb,
    setSecret,
    persistTunnelParameters = realPersistTunnelParameters,
    run = execRunner,
  } = deps;

  const system = systems[0];
  if (!system) {
    throw new Error(
      'wireguard-manager: on_install ran with no deployed system, so there is nothing to converge onto. This is a deploy-ordering defect, not a configuration error.',
    );
  }

  // --- 1. The tunnel ---------------------------------------------------
  // Read live off the provider rather than from a stored copy, so these cannot
  // drift from the tunnel that is actually running (celilo#626's lesson).
  const endpoint = await vpn.getEndpoint();
  persistTunnelParameters({
    endpoint: endpoint.endpoint,
    serverPublicKey: endpoint.serverPublicKey,
    clientPool: endpoint.clientPool,
  });
  logger.info(`Tunnel at ${endpoint.endpoint}; this app may allocate from ${endpoint.clientPool}`);

  // --- 2. Who may enroll ------------------------------------------------
  // D9, stated plainly: the tunnel's client subnet is a registered trusted
  // source, so every peer enrolled here can initiate into every managed zone.
  // The group gate is therefore the whole access-control story for the fleet's
  // control plane, not a nicety — an ungated application would let anyone with
  // an account grant themselves administrator reach.
  //
  // The redirect URI is the app's OWN callback, because the app runs the flow
  // itself now. It used to be `/outpost.goauthentik.io/callback` — an
  // authenticating-proxy outpost that was never deployed, so the client pointed
  // at a route nothing served.
  const oidc = await idp.create_oidc_client({
    client_name: OIDC_CLIENT_NAME,
    redirect_uris: [`https://${managerFqdn(config)}${AUTH_CALLBACK_PATH}`],
    client_type: 'confidential',
    groups: [config.admin_group],
    // `profile` carries preferred_username (who a device belongs to) and
    // `groups` carries the enrollment gate. Neither is optional for this app.
    scopes: ['openid', 'profile', 'groups'],
  });
  await setSecret('oidc_client_id', oidc.client_id);
  await setSecret('oidc_client_secret', oidc.client_secret);
  logger.info(`Enrollment gated on the '${config.admin_group}' group`);

  // The per-application issuer, which is what lands in the `iss` claim and what
  // the app verifies against. `idp_auth_url` is the provider's ORIGIN; the
  // application slug is only known here, from the call above.
  if (!config.idp_auth_url) {
    throw new Error(
      'wireguard-manager: idp_auth_url is empty, so the app has no issuer to verify tokens against. It derives from $capability:idp.auth_url — check that the idp provider is deployed and its capability data carries auth_url.',
    );
  }
  const issuer = `${config.idp_auth_url.replace(/\/$/, '')}/application/o/${oidc.application_slug}/`;

  // D7: a real account, with a password somebody chose. Required rather than
  // generated — an account whose password nothing knows cannot be signed in as,
  // and the login gate would silently degrade to "the page rendered".
  const smokePassword = secrets.smoketest_bot_password;
  if (!smokePassword) {
    throw new Error(
      'wireguard-manager: the smoketest_bot_password secret is not set, so the account the login gate signs in as would be unusable. Set it with `celilo module secret set wireguard-manager smoketest_bot_password <value>`.',
    );
  }
  const smokeUser = await idp.create_user({
    username: SMOKE_USER,
    email: `${SMOKE_USER}@${config.domain}`,
    password: smokePassword,
    // In the enrollment group like any other administrator: a gate that signs in
    // an account exempt from the gate proves nothing about the gate.
    groups: [config.admin_group],
  });
  logger.info(
    smokeUser.created
      ? `Created the ${SMOKE_USER} account in '${config.admin_group}'`
      : `${SMOKE_USER} already exists — refreshed its group membership`,
  );

  // --- 3. How it is reached --------------------------------------------
  // No dns_registrar call, no ACME, no port forward. registerReverseProxy
  // publishes an INTERNAL name only; a device that is not already on the
  // internal zone cannot reach this at all, which is D11.
  await privateWeb.registerReverseProxy({
    path: '/',
    hostname: managerFqdn(config),
    targetHost: system.ipv4_address,
    targetPort: config.app_port,
  });
  logger.info(`${managerFqdn(config)} routed privately → :${config.app_port}`);

  // --- 4. The CA the client will not otherwise trust (D10) --------------
  // The UI is served under the internal CA, so a freshly enrolled device has
  // to trust it before the manager is reachable over the tunnel it just
  // joined. Bundling it with the downloaded config is what closes that loop.
  const caCertificate = await privateWeb.getCaCertificate();

  // The CA lands FIRST and the env file second, because the env file's apply is
  // what restarts the unit — so by the time the app comes back it can already
  // read the bundle it is about to start offering.
  const caWrite = applyRenderedConfig({
    target: { ipv4_address: system.ipv4_address },
    path: CA_BUNDLE_PATH,
    content: caCertificate,
    // A PEM that does not parse is worse than none: the app would bundle it and
    // every enrolled device would import a file that trusts nothing.
    validate: 'openssl x509 -noout -in {path}',
    apply: 'chmod 0644 {path}',
    runner: run,
    timeoutMs: CONVERGE_TIMEOUT_MS,
  });
  if (!caWrite.ok) {
    throw new Error(
      `wireguard-manager: could not converge the internal CA onto ${system.ipv4_address}: ${caWrite.stderr || caWrite.stdout}`,
    );
  }

  const discoveredEnv = [
    `VPN_ENDPOINT=${endpoint.endpoint}`,
    `VPN_SERVER_PUBLIC_KEY=${endpoint.serverPublicKey}`,
    `CLIENT_POOL=${endpoint.clientPool}`,
    `OIDC_ISSUER=${issuer}`,
    `OIDC_CLIENT_ID=${oidc.client_id}`,
    `OIDC_CLIENT_SECRET=${oidc.client_secret}`,
    `OIDC_REDIRECT_URI=https://${managerFqdn(config)}${AUTH_CALLBACK_PATH}`,
    '',
  ].join('\n');

  const envWrite = applyRenderedConfig({
    target: { ipv4_address: system.ipv4_address },
    path: DISCOVERED_ENV_PATH,
    content: discoveredEnv,
    // Carries the OIDC client secret, so it is never world-readable — and an
    // empty file here means the app starts with no tunnel parameters and serves
    // configs that connect to nothing.
    validate: 'test -s {path}',
    apply: `chmod 0600 {path} && systemctl restart ${MANAGER_UNIT}`,
    runner: run,
    timeoutMs: CONVERGE_TIMEOUT_MS,
  });
  if (!envWrite.ok) {
    throw new Error(
      `wireguard-manager: could not converge discovered config onto ${system.ipv4_address}: ${envWrite.stderr || envWrite.stdout}`,
    );
  }

  // The restart above returns as soon as systemd has FORKED the process, not
  // when the app has bound its port — so returning here would report a
  // successful install a second or two before the thing exists. The framework
  // runs `health_check` immediately after this hook, and it read that gap as
  // "the app did not answer", failing the deploy over a service that was fine.
  //
  // Waited on rather than slept through: the condition is observable, so this
  // returns the moment the app answers and only spends the full budget when
  // something is actually wrong.
  const listening = await waitFor(
    () =>
      probe(
        { ipv4_address: system.ipv4_address },
        { kind: 'http', url: `http://127.0.0.1:${config.app_port}/` },
        run,
      ).healthy,
    {
      attempts: 12,
      intervalMs: 5_000,
      onAttempt: (n) => logger.info(`waiting for the app… ${n * 5}s`),
    },
  );
  if (!listening) {
    throw new Error(
      `wireguard-manager: the app did not start listening on :${config.app_port} within 60s. Check \`journalctl -u ${MANAGER_UNIT}\` on ${system.ipv4_address} — it refuses to start when a required value is missing, and names the one it wants.`,
    );
  }

  logger.success(
    `wireguard-manager ready at https://${managerFqdn(config)} — enrollment grants fleet-wide reach (D9)`,
  );
}

export default defineHook<
  WireguardManagerConfig,
  ['control_plane_vpn', 'idp', 'private_web'],
  [],
  'on_install'
>({
  hook: 'on_install',
  requires: ['control_plane_vpn', 'idp', 'private_web'],
  handler: async ({ config, secrets, systems, logger, capabilities }) =>
    managerSetup({
      config,
      secrets,
      systems,
      logger,
      vpn: capabilities.control_plane_vpn,
      idp: capabilities.idp,
      privateWeb: capabilities.private_web,
      setSecret: async (name, value) => {
        execSync(
          `celilo module secret set wireguard-manager ${shellEscape(name)} ${shellEscape(value)}`,
          { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
        );
      },
    }),
});
