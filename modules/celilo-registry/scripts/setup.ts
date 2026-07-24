/**
 * celilo-registry — on_install hook.
 *
 * 1. public_web.registerReverseProxy — HTTPS via Caddy.
 * 2. Provision a confidential introspection OIDC client in the idp
 *    (SECURE_MODULE_PUBLISH.md §5[D-A] / §7 step 2). The registry-server
 *    verifies publish tokens by POSTing them to the idp's RFC 7662
 *    introspection endpoint, authenticating with this client's credentials
 *    (bead ce-s7e wires the verifier itself). This hook only provisions the
 *    client and delivers issuer + introspection endpoint + creds to the
 *    running server.
 *
 * Why the OIDC config is converged onto the box from the hook rather than
 * rendered by Ansible: the client credentials come back from
 * idp.create_oidc_client, which runs IN THIS HOOK PROCESS — after Ansible has
 * already rendered /etc/celilo-registry.env. So the hook writes a drop-in env
 * file (/etc/celilo-registry-oidc.env, a second systemd EnvironmentFile) and
 * restarts the service. Same shape forgejo uses for its OIDC wiring.
 */

import { applyRenderedConfig, defineHook, execRunner } from '@celilo/capabilities';
import type {
  DeployedSystem,
  HookLogger,
  IdpCapability,
  PublicWebCapability,
  Runner,
} from '@celilo/capabilities';
import type { CeliloRegistryConfig } from '../celilo/types';

/** OIDC client name (and thus authentik application slug) for the registry. */
const OIDC_CLIENT_NAME = 'celilo-registry';
/** systemd unit the drop-in env file feeds; restarted to pick up new creds. */
const REGISTRY_UNIT = 'celilo-registry';
/** Second EnvironmentFile the systemd unit loads (see service.j2). */
const OIDC_ENV_PATH = '/etc/celilo-registry-oidc.env';

export interface RegistrySetupDeps {
  config: CeliloRegistryConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { public_web?: PublicWebCapability; idp?: IdpCapability };
  /** Shell runner for on-box ops. Defaults to execRunner; tests inject a mock. */
  run?: Runner;
  /**
   * Persists a module secret. Supplied by the defineHook handler (shells the
   * celilo CLI). Required whenever idp provisioning runs; tests inject a spy.
   */
  setSecret?: (name: string, value: string) => Promise<void>;
}

export async function registrySetup(deps: RegistrySetupDeps): Promise<void> {
  const { config, systems, logger, capabilities } = deps;
  const run = deps.run ?? execRunner;

  if (!capabilities.public_web) {
    throw new Error('public_web capability not available — deploy a Caddy module first');
  }

  const domain = config.domain || 'celilo.computer';
  const pathPrefix = config.path_prefix || '/registry';
  const system = systems[0];
  const containerIp = system?.ipv4_address ?? '';

  if (!containerIp) {
    throw new Error('No deployed system found');
  }

  const registryPort = 3000;

  logger.info(`Registering reverse proxy: ${domain}${pathPrefix} → ${containerIp}:${registryPort}`);

  await capabilities.public_web.registerReverseProxy({
    path: pathPrefix,
    targetHost: containerIp,
    targetPort: registryPort,
    hostname: domain,
  });

  logger.success(`Registry route registered at https://${domain}${pathPrefix}`);

  // Provision the introspection OIDC client + deliver its config to the server.
  if (!capabilities.idp) {
    throw new Error(
      'idp capability not available — deploy an identity provider (e.g. authentik) first',
    );
  }
  if (!deps.setSecret) {
    throw new Error('setSecret not available — cannot persist provisioned OIDC credentials');
  }

  await provisionIntrospectionClient({
    config,
    logger,
    idp: capabilities.idp,
    system,
    run,
    setSecret: deps.setSecret,
  });
}

interface ProvisionDeps {
  config: CeliloRegistryConfig;
  logger: HookLogger;
  idp: IdpCapability;
  system: DeployedSystem;
  run: Runner;
  setSecret: (name: string, value: string) => Promise<void>;
}

/**
 * Provision (idempotently) a confidential OIDC client for token introspection,
 * store its credentials as module secrets, and converge issuer +
 * introspection endpoint + creds onto the box as a systemd env drop-in.
 */
async function provisionIntrospectionClient(deps: ProvisionDeps): Promise<void> {
  const { config, logger, idp, system, run, setSecret } = deps;

  // The idp issuer URL is threaded from the capability data block via the
  // `idp_auth_url` manifest variable (derive_from $capability:idp.auth_url).
  const issuerBase = config.idp_auth_url;
  if (!issuerBase) {
    throw new Error(
      'idp_auth_url config variable is empty — did the manifest derive_from $capability:idp.auth_url land correctly?',
    );
  }

  logger.info(`Provisioning confidential introspection OIDC client '${OIDC_CLIENT_NAME}'`);
  // Confidential client, no browser flow: introspection is machine-to-machine
  // (the registry POSTs presented tokens with these creds), so no redirect_uris.
  // create_oidc_client is idempotent — a re-deploy returns the existing client.
  const oidc = await idp.create_oidc_client({
    client_name: OIDC_CLIENT_NAME,
    redirect_uris: [],
    client_type: 'confidential',
    scopes: ['openid', 'profile', 'groups'],
  });

  // Persist creds as module secrets (rotation + diagnostics). NEVER logged.
  await setSecret('oidc_client_id', oidc.client_id);
  await setSecret('oidc_client_secret', oidc.client_secret);

  // Endpoint conventions (authentik OIDC provider):
  //   issuer:        <auth_url>/application/o/<app-slug>/
  //   introspection: <auth_url>/application/o/introspect/
  // as published in <issuer>/.well-known/openid-configuration.
  const base = issuerBase.replace(/\/+$/, '');
  const issuer = `${base}/application/o/${oidc.application_slug}/`;
  const introspectionEndpoint = `${base}/application/o/introspect/`;

  // Deliver runtime config to the server. Secret rides stdin (never argv/logs).
  // systemd reads this EnvironmentFile as root at unit-load, so 0600 root:root
  // is sufficient (the service user never reads it).
  const envContent =
    `OIDC_ISSUER=${issuer}\n` +
    `OIDC_INTROSPECTION_ENDPOINT=${introspectionEndpoint}\n` +
    `OIDC_CLIENT_ID=${oidc.client_id}\n` +
    `OIDC_CLIENT_SECRET=${oidc.client_secret}\n`;

  const result = applyRenderedConfig({
    target: system,
    path: OIDC_ENV_PATH,
    content: envContent,
    validate: `grep -q '^OIDC_CLIENT_ID=' {path}`,
    apply: `chmod 600 {path} && systemctl restart ${REGISTRY_UNIT}`,
    runner: run,
    timeoutMs: 30_000,
  });
  if (!result.ok) {
    throw new Error(
      `Failed to converge OIDC env onto ${system.ipv4_address}: ${result.stderr || result.stdout}`,
    );
  }

  logger.success(
    `Introspection OIDC client provisioned; issuer ${issuer} wired into registry-server`,
  );
}

export default defineHook<
  CeliloRegistryConfig,
  [],
  ['public_web', 'idp', 'dns_registrar'],
  'on_install'
>({
  hook: 'on_install',
  requires: [],
  optional: ['public_web', 'idp', 'dns_registrar'],
  handler: async ({ config, systems, logger, capabilities }) => {
    const { execSync } = await import('node:child_process');
    const { shellEscape } = await import('@celilo/capabilities');
    // LOCAL: write the provisioned creds into celilo's own secret store by
    // shelling the celilo CLI on the orchestrator (same pattern as forgejo).
    const setSecret = async (name: string, value: string): Promise<void> => {
      execSync(
        `celilo module secret set celilo-registry ${shellEscape(name)} ${shellEscape(value)}`,
        { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
      );
    };
    return registrySetup({ config, systems, logger, capabilities, setSecret });
  },
});
