/**
 * forgejo — on_install hook.
 *
 * Phase 1.4 of v2/CI_PIPELINE.md: wire Authentik OIDC.
 *
 *   1.2 (handled in this file) — public_web.registerReverseProxy
 *   1.4 (this phase)           — idp.create_oidc_client + `forgejo
 *                                admin auth add-oauth` via SSH
 *   1.5 (future)               — firewall.exposeService for SSH +
 *                                dns_registrar.registerHost for DNS
 *
 * Why the OIDC wiring lives in the hook and not in the Ansible role:
 * the client credentials come back from the idp capability call,
 * which runs IN THIS HOOK PROCESS. We could plumb them back to a
 * follow-up Ansible run but that doubles the deploy moving parts.
 * Instead the hook SSHes into the LXC and runs `forgejo admin auth
 * add-oauth` (or `update-oauth` if the source exists) directly.
 *
 * Authentik side: the OIDC client is named "forgejo" (the
 * application_slug returned from create_oidc_client is the slug
 * used in the issuer's well-known URL). Groups "forgejo-admins"
 * and "forgejo-users" are pre-created in Authentik so the
 * operator's UI is consistent; group-claim mapping happens
 * Forgejo-side via --admin-group.
 *
 * Forgejo side: the auth source is named "authentik". That name
 * fixes the redirect URI shape:
 *   https://<forgejo_fqdn>/user/oauth2/authentik/callback
 * which we hand to Authentik as one of the client's allowed
 * redirect URIs.
 */

import { execSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsInternalCapability,
  DnsRegistrarCapability,
  FirewallCapability,
  HookLogger,
  IdpCapability,
  PublicWebCapability,
} from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';

export interface ForgejoSetupDeps {
  config: ForgejoConfig;
  /** The module's deployed system(s); forgejo deploys exactly one container. */
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: {
    public_web?: PublicWebCapability;
    idp?: IdpCapability;
    firewall?: FirewallCapability;
    dns_registrar?: DnsRegistrarCapability;
    dns_internal?: DnsInternalCapability;
  };
  /**
   * Shell runner — defaults to execSync. Tests pass a stub to
   * intercept SSH invocations and forgejo CLI commands without
   * needing a live LXC.
   */
  run?: (cmd: string, opts?: { input?: string }) => { stdout: string; stderr: string };
  /** Module secrets (decrypted). Used by the bot bootstrap to check if forge_api_token is set. */
  secrets?: Record<string, string>;
  /**
   * Stores a secret value for this module. When provided, the celilo-bot bootstrap
   * step runs (ensures the service account exists + mints the API token if unset).
   * Omit in tests that don't exercise the bootstrap path.
   */
  setSecret?: (name: string, value: string) => Promise<void>;
}

const FORGEJO_HTTP_PORT = 3000;
/**
 * Name of the OAuth auth source as Forgejo stores it. This is what
 * appears in `forgejo admin auth list` and what determines the
 * callback URL shape. NEVER rename without also updating the
 * redirect URI Authentik accepts.
 */
const AUTH_SOURCE_NAME = 'authentik';

/**
 * Compute the dedicated SSH hostname (e.g. `git-ssh.forgejo.lab.example.com`).
 *
 * Why a separate hostname instead of reusing forgejo_fqdn for SSH:
 *   - Externally, `forgejo.<domain>` resolves to the firewall's public
 *     IP. The firewall DNATs both :443 (→ caddy → forgejo:3000) and
 *     :2222 (→ forgejo:2222) — same IP, different ports, works fine.
 *   - Internally (split-horizon DNS), `forgejo.<domain>` resolves to
 *     caddy's DMZ IP so HTTPS lands at the reverse proxy without
 *     hairpin NAT. But caddy doesn't speak SSH — it only listens on
 *     :443. So internal SSH on the same hostname returns
 *     "Connection refused".
 *   - Solution: a sibling hostname `git-ssh.<forgejo_fqdn>` with its
 *     own A records:
 *       * External (dns_registrar): → firewall public IP (still hits
 *         the same DNAT, so external `git clone` works).
 *       * Internal (dns_internal): → forgejo container IP directly,
 *         bypassing caddy. Internal `git clone` works.
 *   - Forgejo's SSH_DOMAIN is set to this hostname so the clone URLs
 *     displayed in the UI (e.g. on the repo settings page) point at
 *     the SSH-correct name, regardless of which side of the firewall
 *     the user is on.
 */
function gitSshHostname(forgejoFqdn: string): string {
  return `git-ssh.${forgejoFqdn}`;
}

function defaultRun(
  cmd: string,
  opts: { input?: string } = {},
): { stdout: string; stderr: string } {
  try {
    const stdout = execSync(cmd, {
      input: opts.input,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { stdout, stderr: '' };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? e.message ?? String(err),
    };
  }
}

export async function forgejoSetup(deps: ForgejoSetupDeps): Promise<void> {
  const { config, logger, capabilities } = deps;
  const run = deps.run ?? defaultRun;

  // The forgejo container's own IPv4, from the deployed-systems model
  // (already CIDR-stripped). v2/MODULE_SYSTEMS_ADDRESSING.md.
  const self = deps.systems[0];
  if (!self) {
    throw new Error('No deployed system found for forgejo — check deploy');
  }
  const containerIp = self.ipv4_address;
  const fqdn = config.forgejo_fqdn;

  // 0. celilo-bot service account + API token (ISS-0123).
  // Skipped when setSecret is absent (unit tests that don't exercise bootstrap).
  if (deps.setSecret) {
    await bootstrapCeliloBot({
      containerIp,
      forgejoFqdn: fqdn,
      secrets: deps.secrets ?? {},
      setSecret: deps.setSecret,
      run,
      logger,
    });
  }

  // 1. Reverse-proxy HTTPS via Caddy. (Phase 1.2)
  if (capabilities.public_web) {
    try {
      logger.info(
        `Registering reverse proxy: https://${fqdn} → ${containerIp}:${FORGEJO_HTTP_PORT}`,
      );
      await capabilities.public_web.registerReverseProxy({
        path: '/',
        targetHost: containerIp,
        targetPort: FORGEJO_HTTP_PORT,
        hostname: fqdn,
        websocket: true, // Forgejo's web UI uses ws for live updates
      });
      logger.success(`Forgejo reachable at https://${fqdn}/`);
    } catch (error) {
      // MissingProviderInputError must propagate so the framework runs the
      // targeted provider ensure. register_route raises it when the FQDN is
      // not in any dns_registrar-managed zone (→ that registrar's
      // `managed_domain` ensure). NOTE: the old caddy `managed_hostname`
      // ensure this used to also cover was removed in ISS-0035 — caddy now
      // derives served hostnames from the web_routes table, and per ISS-0081
      // a route the provider never reconciled is raised as a hard error by
      // the public_web capability (caught + re-thrown as a failure below).
      if (error instanceof Error && error.name === 'MissingProviderInputError') {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Route registration failed: ${msg}`);
      throw new Error(`Forgejo public_web registration failed: ${msg}`);
    }
  } else {
    throw new Error(
      'public_web capability not available — deploy a Caddy module first, or check that the celilo-mgmt deploy completed',
    );
  }

  // 2. Authentik OIDC client + Forgejo auth source. (Phase 1.4)
  if (capabilities.idp) {
    await wireOidc({ config, logger, idp: capabilities.idp, containerIp, run });
  } else {
    throw new Error(
      'idp capability not available — deploy an Authentik module first, or check that authentik finished initializing',
    );
  }

  // 3. Git-over-SSH: firewall DNAT + public DNS A record. (Phase 1.5)
  // Order matters: firewall.exposeService returns the external IP we
  // then hand to dns_registrar. Without that IP the DNS record would
  // point nowhere (or worse, at an internal address — see the
  // "Inviolable Rules" in CLAUDE.md's e2e section).
  if (!capabilities.firewall) {
    throw new Error(
      'firewall capability not available — deploy a firewall module (iptables, greenwave) first',
    );
  }
  if (!capabilities.dns_registrar) {
    throw new Error(
      'dns_registrar capability not available — deploy a registrar module (namecheap) first',
    );
  }
  const { externalIp: publicIp, natIp } = await wireSshExposure({
    config,
    logger,
    firewall: capabilities.firewall,
    containerIp,
  });
  await wirePublicDns({
    config,
    logger,
    dns_registrar: capabilities.dns_registrar,
    publicIp,
  });

  // Internal SSH path (split-horizon). git-ssh.<fqdn> must resolve to the
  // firewall NAT IP — the SAME LAN-reachable ingress caddy-fronted hostnames use
  // (ISS-0094) — NOT forgejo's container IP: LAN devices can't route into the
  // service zone, so a container-IP record times out (ISS-0111). caddy doesn't
  // proxy SSH, but the firewall already DNATs natIp:<ssh_port> → forgejo:<ssh_port>
  // (firewall.exposeService, ISS-0098), so the record just points there. Best-
  // effort: if dns_internal isn't deployed, external SSH still works via the
  // firewall's public DNAT.
  if (capabilities.dns_internal) {
    await wireInternalDns({
      config,
      logger,
      dns_internal: capabilities.dns_internal,
      natIp,
    });
  } else {
    logger.warn(
      'dns_internal capability not available — internal-LAN SSH access will only work via ~/.ssh/config override',
    );
  }

  const sshHost = gitSshHostname(fqdn);
  logger.info('Phase 1.5 of v2/CI_PIPELINE.md complete. Forgejo is ready:');
  logger.info(`  • Web UI: https://${fqdn}/  (HTTPS via Caddy)`);
  logger.info(`  • Git over HTTPS: https://${fqdn}/<org>/<repo>.git`);
  logger.info(
    `  • Git over SSH:   ssh://git@${sshHost}:${config.ssh_external_port}/<org>/<repo>.git`,
  );
  logger.info(`  • SSO via Authentik (sign in to https://${fqdn}/user/login)`);
}

interface BotBootstrapDeps {
  containerIp: string;
  forgejoFqdn: string;
  secrets: Record<string, string>;
  setSecret: (name: string, value: string) => Promise<void>;
  run: (cmd: string) => { stdout: string; stderr: string };
  logger: HookLogger;
}

/**
 * Ensures the `celilo-bot` service account exists and `forge_api_token` is set (ISS-0123).
 *
 * First deploy: creates celilo-bot (site-admin, random password never stored),
 * mints a scoped API token, and writes it as the `forge_api_token` secret.
 *
 * Subsequent deploys: celilo-bot exists (skipped); forge_api_token is set (skipped).
 *
 * Token rotation: clear `forge_api_token` via `celilo module secret set forgejo
 * forge_api_token ""` then redeploy — a new token is minted.
 */
async function bootstrapCeliloBot(deps: BotBootstrapDeps): Promise<void> {
  const { containerIp, forgejoFqdn, secrets, setSecret, run, logger } = deps;

  const FORGEJO_CLI =
    'sudo -u forgejo GITEA_WORK_DIR=/var/lib/forgejo /opt/forgejo/forgejo --config /etc/forgejo/app.ini';
  const ssh = (innerCmd: string) =>
    run(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@${containerIp} "${innerCmd}"`,
    );

  // 1. Ensure celilo-bot exists. `admin user list` output contains the username
  //    in the Username column; a simple includes() is reliable given the name is
  //    long enough to be unambiguous.
  logger.info('Checking celilo-bot service account');
  const listResult = ssh(`${FORGEJO_CLI} admin user list 2>/dev/null`);
  if (!listResult.stdout.includes('celilo-bot')) {
    logger.info('Creating celilo-bot service account (site-admin, random password)');
    const email = shellQuote(`celilo-bot@${forgejoFqdn}`);
    const createResult = ssh(
      `${FORGEJO_CLI} admin user create --username celilo-bot --email ${email} --random-password --must-change-password=false --admin`,
    );
    const createError = createResult.stderr
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('Warning:'))
      .join(' | ');
    if (createError) {
      throw new Error(`Failed to create celilo-bot: ${createError}`);
    }
    logger.success('celilo-bot service account created');
  } else {
    logger.info('celilo-bot already exists — skipping creation');
  }

  // 2. Mint + store forge_api_token if not already set.
  if (secrets.forge_api_token) {
    logger.info('forge_api_token already set — skipping token mint');
    return;
  }

  logger.info('Minting scoped API token for celilo-bot');
  // write:organization → org runner registration tokens (source_forge.issue_runner_token).
  // write:repository   → set a repo's CELILO_PUBLISH_TOKEN Actions secret + branch
  //                      protection (source_forge.registerRepo, build-bus Phase 3).
  const tokenResult = ssh(
    `${FORGEJO_CLI} admin user generate-access-token --username celilo-bot --token-name celilo-ops --scopes write:organization,write:repository --raw`,
  );
  const token = tokenResult.stdout.trim();
  if (!token) {
    throw new Error(
      `Token mint failed — empty output from generate-access-token. Stderr: ${tokenResult.stderr}`,
    );
  }

  await setSecret('forge_api_token', token);
  logger.success('celilo-bot API token minted and stored as forge_api_token');
}

interface WireOidcDeps {
  config: ForgejoConfig;
  logger: HookLogger;
  idp: IdpCapability;
  containerIp: string;
  run: (cmd: string, opts?: { input?: string }) => { stdout: string; stderr: string };
}

async function wireOidc(deps: WireOidcDeps): Promise<void> {
  const { config, logger, idp, containerIp, run } = deps;
  const fqdn = config.forgejo_fqdn;
  const redirectUri = `https://${fqdn}/user/oauth2/${AUTH_SOURCE_NAME}/callback`;

  logger.info(`Provisioning OIDC client 'forgejo' in Authentik (redirect ${redirectUri})`);
  const oidc = await idp.create_oidc_client({
    client_name: 'forgejo',
    redirect_uris: [redirectUri],
    client_type: 'confidential',
    // Two groups: admins (granted forgejo admin via --admin-group)
    // and a generic users group. Both pre-created in Authentik so
    // the operator can assign users via the UI immediately. Forgejo
    // matches on the `groups` claim Authentik puts in the token.
    groups: ['forgejo-admins', 'forgejo-users'],
    scopes: ['openid', 'email', 'profile', 'groups'],
  });

  // The idp capability's data block carries the issuer URL. The
  // manifest variable `idp_auth_url` derives from it (see
  // manifest.yml), so we read config.idp_auth_url here.
  const issuerUrl = (config as unknown as { idp_auth_url?: string }).idp_auth_url;
  if (!issuerUrl) {
    throw new Error(
      'idp_auth_url config variable is empty — did the manifest derive_from $capability:idp.data.auth_url land correctly?',
    );
  }
  const autoDiscoverUrl = `${issuerUrl}/application/o/${oidc.application_slug}/.well-known/openid-configuration`;

  // Decide between add-oauth and update-oauth based on whether
  // the source already exists. Re-deploys + secret rotations
  // both end up here; the only difference is which CLI verb fires.
  logger.info(`Checking for existing 'authentik' OAuth source on Forgejo`);
  const listResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@${containerIp} ` +
      `"sudo -u forgejo GITEA_WORK_DIR=/var/lib/forgejo /opt/forgejo/forgejo --config /etc/forgejo/app.ini admin auth list"`,
  );

  // `admin auth list` output format (Forgejo 9.x):
  //   ID  Name        Type        Enabled
  //   1   authentik   OAuth2      true
  // A grep for the source name in any column works (names are
  // tightly-scoped so no false positives with type/enabled).
  const sourceExists = listResult.stdout.includes(AUTH_SOURCE_NAME);
  const verb = sourceExists ? 'update-oauth' : 'add-oauth';

  if (sourceExists) {
    // update-oauth needs an --id; parse it from the list output.
    const lineMatch = listResult.stdout.split('\n').find((line) => line.includes(AUTH_SOURCE_NAME));
    const idMatch = lineMatch?.match(/^\s*(\d+)\s+/);
    if (!idMatch) {
      throw new Error(
        `Found existing '${AUTH_SOURCE_NAME}' auth source but couldn't parse its ID from: ${listResult.stdout}`,
      );
    }
    logger.info(`OAuth source exists (id=${idMatch[1]}); rotating credentials via update-oauth`);
    runForgejoAuthCli({
      run,
      containerIp,
      verb,
      sourceId: Number(idMatch[1]),
      clientId: oidc.client_id,
      clientSecret: oidc.client_secret,
      autoDiscoverUrl,
    });
  } else {
    logger.info(`OAuth source new; registering via add-oauth`);
    runForgejoAuthCli({
      run,
      containerIp,
      verb,
      clientId: oidc.client_id,
      clientSecret: oidc.client_secret,
      autoDiscoverUrl,
    });
  }
  logger.success(`Authentik OIDC wired into Forgejo (${verb})`);
}

interface RunForgejoAuthCliArgs {
  run: (cmd: string, opts?: { input?: string }) => { stdout: string; stderr: string };
  containerIp: string;
  verb: 'add-oauth' | 'update-oauth';
  sourceId?: number;
  clientId: string;
  clientSecret: string;
  autoDiscoverUrl: string;
}

function runForgejoAuthCli(args: RunForgejoAuthCliArgs): void {
  const { run, containerIp, verb, sourceId, clientId, clientSecret, autoDiscoverUrl } = args;
  // Forgejo's admin auth CLI takes the secret via --secret flag. Pass
  // through SSH; the secret appears in `ps` on the LXC briefly. For
  // a celilo-managed LXC where only root has shell, the exposure is
  // acceptable. Better hygiene (stdin / a temp file) would require
  // forgejo CLI to grow a --secret-file flag — out of scope here.
  const idFlag = verb === 'update-oauth' && sourceId !== undefined ? `--id ${sourceId} ` : '';
  const cli =
    `/opt/forgejo/forgejo --config /etc/forgejo/app.ini admin auth ${verb} ${idFlag}` +
    `--name ${AUTH_SOURCE_NAME} ` +
    `--provider openidConnect ` +
    `--key ${shellQuote(clientId)} ` +
    `--secret ${shellQuote(clientSecret)} ` +
    `--auto-discover-url ${shellQuote(autoDiscoverUrl)} ` +
    // Forgejo's --scopes is a REPEATABLE flag (one scope per occurrence), not a
    // single space-separated string. Forgejo <=9 tolerated the space-separated
    // form; Forgejo 15 parses only the first token and rejects the rest as
    // "unexpected arguments". Pass each scope as its own --scopes. (ISS-0169)
    `--scopes openid --scopes email --scopes profile --scopes groups ` +
    `--group-claim-name groups ` +
    `--admin-group forgejo-admins ` +
    `--skip-local-2fa`;
  const result = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@${containerIp} ` +
      `"sudo -u forgejo GITEA_WORK_DIR=/var/lib/forgejo ${cli}"`,
  );
  // Forgejo CLI: warnings can appear on stderr but real failures land
  // on stdout as "Command error: …" with a non-zero exit code. SSH
  // surfaces the remote exit code as its own, and our defaultRun
  // populates stderr from the thrown error. Check both channels so we
  // don't silently log "success" for a remote failure.
  //
  // The Warning filter must operate LINE-BY-LINE: ssh itself writes
  // "Warning: Permanently added '10.0.20.42' (ED25519) to the list of
  // known hosts." to stderr on first contact, and a whole-string
  // .includes('Warning') used to mask the actual forgejo error on the
  // same stderr stream (e.g. when the OIDC discovery URL's cert
  // wasn't yet trusted by the LXC). Filter SSH's own noise out and
  // surface anything else — forgejo's own warnings start with "[W]",
  // not "Warning", so they pass through.
  const stderrError = result.stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('Warning:'))
    .join(' | ');
  const stdoutError = /Command error:/.test(result.stdout)
    ? result.stdout
        .split('\n')
        .filter((l) => l.trim())
        .pop()
    : '';
  if (stderrError || stdoutError) {
    throw new Error(`forgejo admin auth ${verb} failed: ${stderrError || stdoutError}`);
  }
}

/**
 * Single-quote a value for inclusion inside an outer double-quoted
 * SSH command argument. Escapes embedded single quotes by closing
 * the quote, emitting an escaped quote, and reopening.
 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

interface WireSshExposureDeps {
  config: ForgejoConfig;
  logger: HookLogger;
  firewall: FirewallCapability;
  containerIp: string;
}

async function wireSshExposure(
  deps: WireSshExposureDeps,
): Promise<{ externalIp: string; natIp: string }> {
  const { config, logger, firewall, containerIp } = deps;
  logger.info(
    `Exposing SSH on external port ${config.ssh_external_port} → ${containerIp}:${config.ssh_external_port}`,
  );
  // The firewall capability maps each external port to the SAME
  // internal port (no port translation). Forgejo's built-in SSH
  // server therefore listens inside the LXC on ssh_external_port
  // too (Ansible sets SSH_LISTEN_PORT to match — see role tasks).
  const result = await firewall.exposeService({
    internalIp: containerIp,
    ports: [config.ssh_external_port],
    protocol: 'TCP',
    description: `Forgejo git-over-SSH (${config.forgejo_fqdn})`,
  });
  logger.success(
    `SSH exposed: external ${result.externalIp} / NAT ${result.natIp || '(none)'} on :${config.ssh_external_port}`,
  );
  return { externalIp: result.externalIp, natIp: result.natIp };
}

interface WirePublicDnsDeps {
  config: ForgejoConfig;
  logger: HookLogger;
  dns_registrar: DnsRegistrarCapability;
  publicIp: string;
}

async function wirePublicDns(deps: WirePublicDnsDeps): Promise<void> {
  const { config, logger, dns_registrar, publicIp } = deps;
  // Both forgejo.<domain> (HTTPS) and git-ssh.<domain> (SSH) point at
  // the firewall's public IP externally — the firewall DNATs each
  // port to the right backend (caddy for 443, forgejo directly for
  // 2222). Internal split-horizon DNS for these names is set up
  // separately by caddy (for forgejo.<domain>) and by this module's
  // wireInternalDns (for git-ssh.<domain>).
  const hostsToRegister = [config.forgejo_fqdn, gitSshHostname(config.forgejo_fqdn)];

  for (const fqdn of hostsToRegister) {
    logger.info(`Registering public DNS: ${fqdn} → ${publicIp}`);
    try {
      const result = await dns_registrar.registerHost({ fqdn, ip: publicIp });
      if (!result.success) {
        throw new Error(result.error ?? 'unknown dns_registrar error');
      }
      logger.success(`DNS A record set: ${fqdn} → ${publicIp}`);
    } catch (error) {
      // MissingProviderInputError propagates so the cross-module
      // ensure interview can add the missing domain to the
      // registrar's managed_domains list.
      if (error instanceof Error && error.name === 'MissingProviderInputError') {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Forgejo DNS registration failed for ${fqdn}: ${msg}`);
    }
  }
}

interface WireInternalDnsDeps {
  config: ForgejoConfig;
  logger: HookLogger;
  dns_internal: DnsInternalCapability;
  natIp: string;
}

async function wireInternalDns(deps: WireInternalDnsDeps): Promise<void> {
  const { config, logger, dns_internal, natIp } = deps;
  const sshHost = gitSshHostname(config.forgejo_fqdn);
  if (!natIp) {
    // No firewall NAT IP means nothing LAN-routable to point at. Registering the
    // container IP would resolve to an address LAN devices can't reach — the
    // ISS-0111 bug. Skip; external SSH still works via the public DNAT.
    logger.warn(
      `No firewall NAT IP available — skipping internal SSH DNS for ${sshHost}; LAN SSH would need a ~/.ssh/config override`,
    );
    return;
  }
  logger.info(
    `Registering internal DNS: ${sshHost} → ${natIp} (firewall NAT IP; DNAT to forgejo:${config.ssh_external_port})`,
  );
  try {
    await dns_internal.registerRecord({
      host: sshHost,
      type: 'A',
      value: natIp,
    });
    logger.success(`Internal DNS A record set: ${sshHost} → ${natIp}`);
  } catch (error) {
    // Non-fatal: external SSH still works via the firewall DNAT
    // path. Internal LAN clients fall back to using ~/.ssh/config
    // host overrides or the IP directly.
    const msg = error instanceof Error ? error.message : String(error);
    logger.warn(`Internal DNS registration failed for ${sshHost} (non-fatal): ${msg}`);
  }
}

export default defineHook<
  ForgejoConfig,
  [],
  ['public_web', 'idp', 'firewall', 'dns_registrar', 'dns_internal'],
  'on_install'
>({
  hook: 'on_install',
  requires: [],
  optional: ['public_web', 'idp', 'firewall', 'dns_registrar', 'dns_internal'],
  handler: async ({ config, systems, logger, capabilities, secrets }) => {
    const { execSync } = await import('node:child_process');
    const setSecret = async (name: string, value: string): Promise<void> => {
      execSync(
        `celilo module secret set forgejo ${shellQuote(name)} ${shellQuote(value)}`,
        { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
      );
    };
    return forgejoSetup({ config, systems, logger, capabilities, secrets, setSecret });
  },
});
