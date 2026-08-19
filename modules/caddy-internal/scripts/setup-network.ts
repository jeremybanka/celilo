/**
 * caddy-internal — on_install.
 *
 * Read this next to `modules/caddy/scripts/setup-network.ts`. That hook does
 * four things: expose :80/:443 on the firewall's EXTERNAL interface, publish a
 * public A record per hostname, render the Caddyfile, then wait for ACME. This
 * one keeps the shape and drops the public half, and the omissions are the
 * capability:
 *
 *   - `firewall.exposeService` is called WITH `ingressIp`, which renders a
 *     single DNAT on a dedicated `internal`-subnet address and nothing on the
 *     external interface. The internet has no address to dial;
 *   - no `dns_registrar` — no public name is published, so the hostnames do not
 *     resolve outside the fleet at all;
 *   - no ACME wait — `tls internal` issues from Caddy's own CA the moment the
 *     config loads, with no challenge and therefore nothing to wait for.
 *
 * The internal DNS record is split-horizon, for the same reason caddy's is
 * (openspec/specs/internal-dns-zone-views/spec.md). This ingress lives in `dmz`
 * (celilo#879): LAN devices have no route into the 10-net and must be handed
 * the ingress IP, while systems already inside the segmented zones cannot route
 * to an `internal`-subnet address and must be handed the ingress's own dmz IP.
 * Two audiences, two answers, one record.
 */

import { defineHook, execRunner, probe, waitFor } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsInternalCapability,
  FirewallCapability,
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
  capabilities: { dns_internal?: DnsInternalCapability; firewall?: FirewallCapability };
  run?: Runner;
}

export async function caddyInternalSetup(deps: CaddyInternalSetupDeps): Promise<void> {
  const { config, systems, logger, capabilities, run = execRunner } = deps;

  // The ingress's OWN address — its dmz IP, where the Caddyfile is converged
  // and what in-zone clients dial directly.
  const systemIp = systems[0]?.ipv4_address ?? '';
  if (!systemIp) {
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

  // How the operator's LAN reaches a dmz-resident ingress (celilo#879).
  //
  // `ingressIp` is what makes this safe to do from a module that must never be
  // publicly reachable: with it set the firewall renders ONE DNAT, on an
  // address that only exists on its internal side, and leaves the external
  // interface alone. Without it `exposeService` would open :80/:443 to the
  // internet, which is the thing this module exists not to do — so the call is
  // made only when the address has been allocated.
  const ingressIp = config.ingress_ip ?? '';
  const firewall = capabilities.firewall;
  if (ingressIp && firewall) {
    await firewall.exposeService({
      internalIp: systemIp,
      ports: [80, 443],
      protocol: 'TCP',
      description: 'fleet-only ingress (private_web)',
      ingressIp,
    });
    logger.success(`caddy-internal: reachable from the internal zone at ${ingressIp}`);
  } else if (ingressIp && !firewall) {
    // Non-fatal: no firewall provider means no segmented zones to be behind, so
    // the ingress is directly reachable and the DNAT would have nothing to do.
    logger.warn(
      `caddy-internal: ingress_ip ${ingressIp} allocated but no firewall capability — internal-zone devices reach this ingress only if the network is flat.`,
    );
  }

  // The LAN/default answer is the ingress IP when there is one, because that is
  // the only address an unmanaged LAN device can route to (the ISS-0094 shape).
  // In-zone clients cannot route to it, so they get the dmz address as a
  // source-based view override. On a flat network the two are the same and the
  // override is omitted.
  const lanValue = ingressIp || systemIp;
  const zoneRoutableValue = lanValue !== systemIp ? systemIp : undefined;
  for (const fqdn of hostnames) {
    await capabilities.dns_internal.registerRecord({
      host: fqdn,
      type: 'A',
      value: lanValue,
      zoneRoutableValue,
    });
    const viewNote = zoneRoutableValue ? ` (in-zone view → ${zoneRoutableValue})` : '';
    logger.success(`caddy-internal: ${fqdn} → ${lanValue}${viewNote} (internal view only)`);
  }

  // Render from the routes celilo holds, never an empty list: this hook runs on
  // every redeploy, and rendering an empty config would silently unserve every
  // consumer's site (caddy's ISS-0032 outage, available here for free).
  reconcileCaddyfile({
    routes: parseRoutes(config.routes),
    hostnames,
    systemIp,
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
  //
  // A read-only check, so it is `probe`'s `command` kind rather than the
  // raw-exec escape hatch: the primitive already expresses "run this and tell
  // me whether the output contains X", which is the whole of what this needs.
  const caReady = await waitFor(
    () =>
      probe(
        { ipv4_address: systemIp },
        { kind: 'command', command: CA_ROOT_COMMAND, expectStdoutIncludes: 'BEGIN CERTIFICATE' },
        run,
        { timeoutMs: 10_000 },
      ).healthy,
    {
      attempts: 10,
      intervalMs: 3_000,
      onAttempt: (n) => logger.info(`waiting for the local CA (${n * 3}s)`),
    },
  );
  if (!caReady) {
    throw new Error(
      `caddy-internal: Caddy has not written its local CA root on ${systemIp} after 30s. Every certificate this ingress serves comes from that CA, and a consumer cannot bundle a trust anchor that does not exist — check \`journalctl -u caddy\` for a TLS error.`,
    );
  }
  logger.success('caddy-internal: local CA ready — consumers can bundle the trust anchor');
}

// `optional` rather than `requires` for dns_internal here to match the manifest,
// which declares it optional only to route around celilo#854 (see the comment
// there). The handler's own check is the real gate, and it throws — so
// "optional" costs nothing except a slightly later, and considerably clearer,
// error. `firewall` is optional in the honest sense: a flat network has none.
export default defineHook<CaddyInternalConfig, [], ['dns_internal', 'firewall'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['dns_internal', 'firewall'],
  handler: async ({ config, systems, logger, capabilities }) =>
    caddyInternalSetup({ config, systems, logger, capabilities }),
});
