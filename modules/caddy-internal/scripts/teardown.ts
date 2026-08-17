/**
 * caddy-internal — on_uninstall.
 *
 * Reverses the one on_install side effect this module has to reverse itself:
 * the internal DNS records. They live on a different host (the resolver), so a
 * terraform destroy of this container does not take them with it — left behind,
 * the fleet keeps resolving a name to an address nothing answers on.
 *
 * The ingress-IP DNAT is deliberately NOT undone here. Withdrawal is not on the
 * firewall consumer surface at all (openspec/changes/consumer-removal-cleanup,
 * D11): the firewall provider's own `on_consumer_removed` re-renders its
 * ruleset with this module's rows excluded. Two withdrawal paths that can
 * disagree is what left orphaned DNAT rules on the box.
 *
 * Everything is best-effort: a teardown failure must not block `module remove`.
 */

import { defineHook, execRunner, runAppCommand, serviceCtl } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsInternalCapability,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { CaddyInternalConfig } from '../celilo/types';
import { parseHostnames } from './private-routes';

export interface CaddyInternalTeardownDeps {
  config: CaddyInternalConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { dns_internal?: DnsInternalCapability };
  run?: Runner;
}

export async function caddyInternalTeardown(deps: CaddyInternalTeardownDeps): Promise<void> {
  const { config, systems, logger, capabilities, run = execRunner } = deps;

  const system = systems[0];
  const systemIp = system?.ipv4_address ?? '';
  // The address on_install actually wrote into the record — the LAN-facing
  // ingress IP where one was allocated, this host's own address otherwise.
  // Deleting by a different value leaves the record behind (celilo#879).
  const recordValue = config.ingress_ip || systemIp;

  if (capabilities.dns_internal && recordValue) {
    for (const fqdn of parseHostnames(config.hostnames)) {
      try {
        await capabilities.dns_internal.deleteRecord({ host: fqdn, type: 'A', value: recordValue });
        logger.info(`caddy-internal: removed internal record for ${fqdn}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.warn(`caddy-internal: could not remove ${fqdn} (continuing): ${msg}`);
      }
    }
  }

  if (!system) {
    logger.warn('caddy-internal: no deployed system; skipping host-side cleanup');
    return;
  }

  const stop = serviceCtl(system, 'caddy', 'stop', run, { timeoutMs: 15_000 });
  serviceCtl(system, 'caddy', 'disable', run, { timeoutMs: 15_000 });
  if (!stop.ok) {
    logger.warn(`caddy-internal: could not stop caddy (continuing): ${stop.stderr || stop.stdout}`);
  }

  // escape-hatch: removing the runtime config, the local CA's PKI store and the
  // web roots is app-state cleanup no capability owns. Best-effort. Included so
  // a MACHINE deploy tears down to the same state a container deploy does —
  // there terraform destroy takes the lot.
  const clean = runAppCommand(
    system,
    'rm -rf /etc/caddy/Caddyfile /var/lib/caddy/.local/share/caddy /srv/www 2>/dev/null; true',
    run,
    { timeoutMs: 15_000 },
  );
  if (clean.ok) {
    logger.info(`caddy-internal: cleared config, local CA and web roots on ${systemIp}`);
  }
}

export default defineHook<CaddyInternalConfig, [], ['dns_internal'], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: [],
  optional: ['dns_internal'],
  handler: async ({ config, systems, logger, capabilities }) =>
    caddyInternalTeardown({ config, systems, logger, capabilities }),
});
