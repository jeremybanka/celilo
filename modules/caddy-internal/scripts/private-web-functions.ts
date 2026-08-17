/**
 * caddy-internal — the `private_web` capability.
 *
 * MODULE-PROVIDED, deliberately, where `public_web` is framework-provided
 * (`createPublicWeb` lives in `@celilo/capabilities` and writes celilo's
 * `web_routes` table). Two things follow from that choice and both are the
 * point:
 *
 *  - The route table is caddy-internal's own module config, so celilo core
 *    grows no table, no service and no knowledge of private ingress
 *    (celilo#846). It also cannot leak: caddy derives its served hostnames from
 *    every row of `web_routes`, so a private route stored there would be served
 *    by the PUBLIC caddy. Storage is the privacy boundary here, not policy.
 *  - Route changes take effect in the call, not on an event. See ./reconcile.
 *
 * WHAT THIS NEVER DOES. No `firewall.exposeService`, no `dns_registrar`. Those
 * absences are the capability (openspec/changes/wireguard-manager/design.md
 * D10). The hostnames are registered in the fleet's INTERNAL view by the deploy
 * hook, and the certificate comes from Caddy's own local CA.
 *
 * WHY A ROUTE CANNOT INVENT A HOSTNAME. `public_web` lets a consumer name a new
 * FQDN because it can make one reachable — it reaches the registrar itself. A
 * capability factory gets no capabilities of its own, so this one has no way to
 * add an internal DNS record for a name it has never served; registering the
 * route would produce a site block nobody can resolve. It refuses instead, and
 * says which operator command adds the name.
 */

import { execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defineCapabilityFunction,
  execRunner,
  remoteExec,
  runAppCommand,
  shellEscape,
  streamRestore,
  validateRegisterPrivateProxyRequest,
} from '@celilo/capabilities';
import type {
  DeployedSystem,
  HookLogger,
  PublishStaticSiteRequest,
  PublishStaticSiteResult,
  RegisterReverseProxyRequest,
  RegisterReverseProxyResult,
  Runner,
} from '@celilo/capabilities';
import type { CaddyInternalConfig } from '../celilo/types';
import {
  type PrivateRoute,
  parseHostnames,
  parseRoutes,
  removeRoutesOf,
  requirePem,
  slugFor,
  upsertRoute,
  webRoot,
} from './private-routes';
import { reconcileCaddyfile } from './reconcile';

const SSH_TIMEOUT_MS = 30_000;

/**
 * Caddy's local CA root, as written by `tls internal`.
 *
 * `~caddy` rather than a literal home directory: Debian's package puts caddy's
 * data under /var/lib/caddy and recent Ubuntu builds under /home/caddy, and the
 * remote shell resolves whichever applies. Same reasoning as caddy's cert probe.
 */
export const CA_ROOT_COMMAND =
  'cat ~caddy/.local/share/caddy/pki/authorities/local/root.crt 2>/dev/null';

/**
 * escape-hatch: reaches celilo itself, and no capability models "persist my own
 * module config". Same route `iptables` takes for `interface_baseline` and
 * `wireguard` for `registered_peers`.
 *
 * It THROWS. A warn-and-continue would leave the Caddyfile converged with a
 * route celilo has no record of: the next deploy would render it away and the
 * consumer's site would vanish, with every log line green. `iptables` shipped a
 * whole feature that never armed because this write only warned.
 *
 * The key is a LITERAL in the argv, not a constant: the gate that checks a
 * module only writes keys its manifest declares
 * (`apps/celilo/test-integration/module/module-writes-declared-config-keys.test.ts`)
 * reads this shape out of the source and cannot follow an indirection.
 */
function realWriteRoutes(routes: PrivateRoute[]): void {
  execFileSync('celilo', [
    'module',
    'config',
    'set',
    'caddy-internal',
    'routes',
    JSON.stringify(routes),
  ]);
}

/**
 * Copy a directory to the ingress host, additively.
 *
 * Additive on purpose (the ISS-0102 reasoning): build output is content-hashed,
 * so a new release adds new filenames while index.html is overwritten. Wiping
 * the directory first 404s the chunks a browser mid-session still references.
 */
function realUploadDirectory(ingressIp: string, sourceDir: string, destDir: string): number {
  const target = { ipv4_address: ingressIp };
  const source = shellEscape(sourceDir.endsWith('/') ? sourceDir : `${sourceDir}/`);
  const dest = shellEscape(destDir);

  // The transfer goes through `streamRestore` rather than a hand-built
  // `tar | ssh` pipe. Two reasons, and the second is why a local tar file is
  // worth the temp dir: every remote call in this repo must go through a
  // remote-ops primitive (`apps/celilo/src/policy/no-hand-built-ssh.test.ts`
  // is the gate), and `streamRestore` pipes file→ssh→remote-stdin without the
  // bytes passing through Node, so a content-hashed asset arrives
  // byte-for-byte.
  const staging = mkdtempSync(join(tmpdir(), 'celilo-private-web-'));
  const archive = join(staging, 'site.tar');
  try {
    execSync(`tar -cf ${shellEscape(archive)} -C ${source} .`, {
      timeout: 120_000,
      stdio: 'pipe',
    });

    const made = remoteExec(target, `mkdir -p ${dest}`, { timeoutMs: 30_000 });
    if (!made.ok) {
      throw new Error(`could not create ${destDir} on ${ingressIp}: ${made.stderr || made.stdout}`);
    }

    // Additive on purpose (the ISS-0102 reasoning): build output is
    // content-hashed, so a new release adds new filenames while index.html is
    // overwritten. Wiping the directory first 404s the chunks a browser
    // mid-session still references.
    const unpacked = streamRestore(target, archive, `tar -xf - -C ${dest}`, execRunner, {
      timeoutMs: 120_000,
    });
    if (!unpacked.ok) {
      throw new Error(
        `could not unpack the site onto ${ingressIp}: ${unpacked.stderr || unpacked.stdout}`,
      );
    }

    const owned = remoteExec(target, `chown -R caddy:caddy ${dest}`, { timeoutMs: 30_000 });
    if (!owned.ok) {
      throw new Error(
        `uploaded ${destDir} but could not give it to caddy: ${owned.stderr || owned.stdout}`,
      );
    }

    const listed = remoteExec(target, `find ${dest} -type f | wc -l`, { timeoutMs: 30_000 });
    return Number.parseInt(listed.stdout.trim(), 10) || 0;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export interface PrivateWebDeps {
  config: CaddyInternalConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  /** The module CALLING this capability — what scopes every route below. */
  consumerModuleId: string;
  run?: Runner;
  writeRoutes?: (routes: PrivateRoute[]) => void;
  uploadDirectory?: (ingressIp: string, sourceDir: string, destDir: string) => number;
}

export function createPrivateWeb(deps: PrivateWebDeps) {
  const {
    config,
    systems,
    logger,
    consumerModuleId,
    run = execRunner,
    writeRoutes = realWriteRoutes,
    uploadDirectory = realUploadDirectory,
  } = deps;

  const hostnames = parseHostnames(config.hostnames);
  const ingressIp = systems[0]?.ipv4_address ?? '';

  // Seeded once and maintained in memory for the life of the capability object,
  // which the loader rebuilds on every hook run. Within a run this accumulator
  // is what makes N registrations land as N routes rather than each overwriting
  // the last from a stale snapshot — the same reasoning as `control_plane_vpn`.
  let routes = parseRoutes(config.routes);

  const requireConsumer = (): string => {
    if (!consumerModuleId) {
      throw new Error(
        'caddy-internal: private_web was called with no consumer module. Every route is owned by the module that registered it — an unowned route could never be withdrawn.',
      );
    }
    return consumerModuleId;
  };

  const resolveHostname = (requested?: string): string => {
    if (hostnames.length === 0) {
      throw new Error(
        'caddy-internal: no hostnames configured, so there is nothing to serve a route under. Set them with `celilo module config set caddy-internal hostnames \'["vpn.example.org"]\'` and redeploy.',
      );
    }
    if (!requested) return hostnames[0] as string;
    if (!hostnames.includes(requested)) {
      throw new Error(
        `caddy-internal: ${requested} is not one of this ingress's hostnames (${hostnames.join(', ')}). Unlike public_web this capability cannot make a new name resolvable on its own — the internal DNS record is registered by the deploy. Add it with \`celilo module config set caddy-internal hostnames\` and redeploy, then register the route.`,
      );
    }
    return requested;
  };

  const commit = (next: PrivateRoute[]): void => {
    // Persisted BEFORE the converge, so a failed write stops the change while
    // the running config is still the one celilo has a record of.
    writeRoutes(next);
    routes = next;
    reconcileCaddyfile({ routes, hostnames, ingressIp, run, logger });
  };

  return {
    get defaultHostname(): string {
      return hostnames[0] ?? '';
    },

    async publishStaticSite(request: PublishStaticSiteRequest): Promise<PublishStaticSiteResult> {
      const moduleId = requireConsumer();
      const hostname = resolveHostname(request.hostname);
      const slug = slugFor(moduleId, request.path);

      const filesUploaded = uploadDirectory(ingressIp, request.sourceDir, webRoot(slug));
      commit(
        upsertRoute(routes, {
          module_id: moduleId,
          slug,
          type: 'static',
          path: request.path,
          hostname,
        }),
      );
      logger.info(`caddy-internal: ${moduleId} serving ${hostname}${request.path} (fleet only)`);

      // No content hash. `public_web` stores one on the route row to detect an
      // unchanged upload; there is no row here to store it on, and inventing a
      // field nothing reads would be a value that can only go stale.
      return { success: true, path: request.path, filesUploaded, contentHash: '' };
    },

    async registerReverseProxy(
      request: RegisterReverseProxyRequest,
    ): Promise<RegisterReverseProxyResult> {
      const moduleId = requireConsumer();
      // Defence in depth: the contract ships this validator so both sides can
      // run it. The loopback rejection is the one that matters — a route to
      // 127.0.0.1 resolves on the INGRESS and serves caddy's own port.
      const validation = validateRegisterPrivateProxyRequest(request);
      if (!validation.valid) {
        throw new Error(`caddy-internal: ${validation.errors.join('; ')}`);
      }
      const hostname = resolveHostname(request.hostname);

      commit(
        upsertRoute(routes, {
          module_id: moduleId,
          slug: slugFor(moduleId, request.path),
          type: 'reverse_proxy',
          path: request.path,
          hostname,
          target_host: request.targetHost,
          target_port: request.targetPort,
          websocket: request.websocket,
        }),
      );
      logger.info(
        `caddy-internal: ${moduleId} proxying ${hostname}${request.path} → ${request.targetHost}:${request.targetPort} (fleet only)`,
      );
      return { success: true, path: request.path };
    },

    /**
     * PROVIDER-SIDE (openspec/changes/consumer-removal-cleanup, D11). Not on
     * `PrivateWebCapability`, so no consumer can reach it: withdrawal is this
     * module's job, driven by its own `on_consumer_removed` hook. The scoping
     * that used to make `unregisterRoutes()` safe for a consumer to call is what
     * makes this correct for the provider — the departing consumer's id is bound
     * at factory time, so this can only ever drop that module's routes.
     *
     * Re-renders the Caddyfile from what is LEFT rather than deleting a block,
     * so a hostname another consumer still serves survives because someone still
     * claims it.
     */
    async withdrawConsumer(): Promise<void> {
      const moduleId = requireConsumer();
      const departing = routes.filter((r) => r.module_id === moduleId);
      if (departing.length === 0) {
        // Not an error: a consumer may never have registered anything, and a
        // removal is dispatched to every provider of a capability it declared.
        logger.info(`caddy-internal: ${moduleId} had no routes to withdraw`);
        return;
      }
      logger.info(`caddy-internal: withdrawing ${departing.length} route(s) of ${moduleId}`);
      commit(removeRoutesOf(routes, moduleId));

      // escape-hatch: reclaiming a departed consumer's static web root. No
      // capability owns asset-root teardown. Best-effort — once the route is
      // gone the directory serves nothing, so it must not fail the withdrawal.
      for (const route of departing.filter((r) => r.type === 'static')) {
        const dir = webRoot(route.slug);
        const result = runAppCommand(
          { ipv4_address: ingressIp },
          `rm -rf ${shellEscape(dir)}`,
          run,
          { timeoutMs: SSH_TIMEOUT_MS },
        );
        if (result.ok) {
          logger.info(`caddy-internal: reclaimed ${dir}`);
        } else {
          logger.warn(
            `caddy-internal: could not remove ${dir} (continuing): ${result.stderr || result.stdout}`,
          );
        }
      }
    },

    async getCaCertificate(): Promise<string> {
      // escape-hatch: reading Caddy's own PKI root off the box is a file read
      // with no capability behind it. Read LIVE rather than stored — a copy of
      // a CA certificate is one careless read away from being handed out after
      // the CA has been regenerated (the celilo#626 shape), and this one is
      // what a person's browser is being asked to trust.
      const result = runAppCommand({ ipv4_address: ingressIp }, CA_ROOT_COMMAND, run, {
        timeoutMs: SSH_TIMEOUT_MS,
      });
      if (!result.ok) {
        throw new Error(
          `caddy-internal: could not read the internal CA certificate from ${ingressIp}: ${result.stderr || result.stdout}. Caddy writes it the first time it issues a certificate — if no route has been served yet there is nothing to hand out.`,
        );
      }
      return requirePem(result.stdout);
    },
  };
}

export default defineCapabilityFunction({
  capability: 'private_web' as const,
  handler: ({
    config,
    systems,
    logger,
    consumerModuleId,
  }: {
    config: CaddyInternalConfig;
    systems: DeployedSystem[];
    logger: HookLogger;
    consumerModuleId: string;
  }) => createPrivateWeb({ config, systems, logger, consumerModuleId }),
});
