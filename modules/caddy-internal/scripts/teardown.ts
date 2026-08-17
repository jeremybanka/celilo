/**
 * caddy-internal — on_uninstall.
 *
 * Reverses on_install's ONE external side effect: the internal DNS records.
 * They live on a different host (the resolver), so a terraform destroy of this
 * container does not take them with it — left behind, the fleet keeps resolving
 * a name to an address nothing answers on. There is no firewall rule to undo,
 * because none was ever installed.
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
  const ingressIp = system?.ipv4_address ?? '';

  if (capabilities.dns_internal && ingressIp) {
    for (const fqdn of parseHostnames(config.hostnames)) {
      try {
        await capabilities.dns_internal.deleteRecord({ host: fqdn, type: 'A', value: ingressIp });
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
    logger.info(`caddy-internal: cleared config, local CA and web roots on ${ingressIp}`);
  }
}

export default defineHook<CaddyInternalConfig, [], ['dns_internal'], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: [],
  optional: ['dns_internal'],
  handler: async ({ config, systems, logger, capabilities }) =>
    caddyInternalTeardown({ config, systems, logger, capabilities }),
});
