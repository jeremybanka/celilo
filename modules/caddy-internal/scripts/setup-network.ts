/**
 * caddy-internal — on_install.
 *
 * Read this next to `modules/caddy/scripts/setup-network.ts`. That hook does
 * four things: expose :80/:443 through the firewall, publish a public A record
 * per hostname, render the Caddyfile, then wait for ACME. This one does ONE of
 * them, and the three it omits are the capability:
 *
 *   - no `firewall.exposeService` — nothing is reachable from the internet;
 *   - no `dns_registrar` — no public name is published, so the hostnames do not
 *     resolve outside the fleet at all;
 *   - no ACME wait — `tls internal` issues from Caddy's own CA the moment the
 *     config loads, with no challenge and therefore nothing to wait for.
 *
 * What remains is the internal DNS record and the Caddyfile. The record points
 * at the ingress's OWN address, with no `zoneRoutableValue`: caddy needs a
 * split-horizon view because LAN devices reach it through the firewall's NAT
 * ingress while in-zone systems need its dmz address. This ingress lives in the
 * `internal` zone with the devices it serves, so there is one answer and both
 * views are it.
 */

import { defineHook, execRunner, runAppCommand, waitFor } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsInternalCapability,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { CaddyInternalConfig } from '../celilo/types';
import { parseHostnames, parseRoutes } from './private-routes';
import { CA_ROOT_COMMAND } from './private-web-functions';
import { reconcileCaddyfile } from './reconcile';

export interface CaddyInternalSetupDeps {
  config: CaddyInternalConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { dns_internal?: DnsInternalCapability };
  run?: Runner;
}

export async function caddyInternalSetup(deps: CaddyInternalSetupDeps): Promise<void> {
  const { config, systems, logger, capabilities, run = execRunner } = deps;

  const ingressIp = systems[0]?.ipv4_address ?? '';
  if (!ingressIp) {
    throw new Error('caddy-internal: no deployed system found');
  }

  const hostnames = parseHostnames(config.hostnames);
  if (hostnames.length === 0) {
    throw new Error(
      'caddy-internal: no hostnames configured. Set them with `celilo module config set caddy-internal hostnames \'["vpn.example.org"]\'`.',
    );
  }

  if (!capabilities.dns_internal) {
    // REQUIRED rather than best-effort, and this differs from caddy on purpose.
    // caddy warns and carries on because its names are already published
    // publicly; these names are published nowhere else, so an ingress whose
    // records were skipped serves an FQDN that resolves for nobody.
    throw new Error(
      'caddy-internal: no dns_internal provider. This ingress publishes NO public record, so the internal view is the only place its hostnames can resolve. Deploy an internal resolver (e.g. knot-unbound-internal) first.',
    );
  }

  for (const fqdn of hostnames) {
    await capabilities.dns_internal.registerRecord({ host: fqdn, type: 'A', value: ingressIp });
    logger.success(`caddy-internal: ${fqdn} → ${ingressIp} (internal view only)`);
  }

  // Render from the routes celilo holds, never an empty list: this hook runs on
  // every redeploy, and rendering an empty config would silently unserve every
  // consumer's site (caddy's ISS-0032 outage, available here for free).
  reconcileCaddyfile({
    routes: parseRoutes(config.routes),
    hostnames,
    ingressIp,
    run,
    logger,
  });

  // Wait for the local CA to exist before this hook reports success.
  //
  // Caddy creates it lazily — the first time `tls internal` actually issues a
  // certificate, which is moments after the reload above rather than during it.
  // A consumer deploying immediately afterwards calls `getCaCertificate()` and
  // can find nothing there, and the failure lands in the CONSUMER's deploy over
  // a file the provider owns. The provider promises the certificate, so the
  // provider waits for it. There is no ACME here, so the wait is seconds, not
  // the 90 caddy budgets for a challenge.
  const caReady = await waitFor(
    () =>
      runAppCommand({ ipv4_address: ingressIp }, CA_ROOT_COMMAND, run, {
        timeoutMs: 10_000,
      }).stdout.includes('BEGIN CERTIFICATE'),
    {
      attempts: 10,
      intervalMs: 3_000,
      onAttempt: (n) => logger.info(`waiting for the local CA (${n * 3}s)`),
    },
  );
  if (!caReady) {
    throw new Error(
      `caddy-internal: Caddy has not written its local CA root on ${ingressIp} after 30s. Every certificate this ingress serves comes from that CA, and a consumer cannot bundle a trust anchor that does not exist — check \`journalctl -u caddy\` for a TLS error.`,
    );
  }
  logger.success('caddy-internal: local CA ready — consumers can bundle the trust anchor');
}

// `optional` rather than `requires` here to match the manifest, which declares
// dns_internal optional only to route around celilo#854 (see the comment there).
// The handler's own check is the real gate, and it throws — so "optional" costs
// nothing except a slightly later, and considerably clearer, error.
export default defineHook<CaddyInternalConfig, [], ['dns_internal'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['dns_internal'],
  handler: async ({ config, systems, logger, capabilities }) =>
    caddyInternalSetup({ config, systems, logger, capabilities }),
});
