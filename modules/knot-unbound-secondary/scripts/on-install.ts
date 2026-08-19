import { defineHook } from '@celilo/capabilities';
import type { DeployedSystem, FirewallCapability, HookLogger } from '@celilo/capabilities';
import type { KnotUnboundSecondaryConfig } from '../celilo/types';

export interface SecondaryOnInstallDeps {
  config: KnotUnboundSecondaryConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { firewall?: FirewallCapability };
}

export async function secondaryOnInstall(deps: SecondaryOnInstallDeps): Promise<void> {
  const { config, systems, logger, capabilities } = deps;
  const internalIp = systems[0]?.ipv4_address ?? '';
  if (!internalIp) {
    throw new Error('No deployed secondary DNS system found');
  }

  const ingressIp = config.dmz_ingress_ip;
  const firewall = capabilities.firewall;
  if (!firewall) {
    throw new Error(
      `No firewall capability available to expose secondary DNS ingress ${ingressIp}`,
    );
  }

  logger.info(
    `Exposing secondary DNS ${ingressIp}:{53,5353} → ${internalIp}:{53,5353}`,
  );
  for (const protocol of ['UDP', 'TCP'] as const) {
    await firewall.exposeService({
      internalIp,
      ports: [53, 5353],
      protocol,
      description: 'internal DNS secondary and zone replication',
      ingressIp,
    });
  }
  logger.success(`Secondary DNS protected-zone ingress ready at ${ingressIp}`);
}

export default defineHook<KnotUnboundSecondaryConfig, [], ['firewall'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['firewall'],
  handler: async ({ config, systems, capabilities, logger }) =>
    secondaryOnInstall({ config, systems, capabilities, logger }),
});
