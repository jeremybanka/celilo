import { defineHook, execRunner } from '@celilo/capabilities';
import type { DeployedSystem, HookLogger, Runner } from '@celilo/capabilities';
import type { KnotUnboundSecondaryConfig } from '../celilo/types';

export interface SecondaryHealthDeps {
  run: Runner;
  config: KnotUnboundSecondaryConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export async function secondaryHealthCheck(deps: SecondaryHealthDeps): Promise<void> {
  const { run, config, systems, logger } = deps;
  const serverIp = systems[0]?.ipv4_address ?? '';
  if (!serverIp) throw new Error('No deployed secondary DNS system found');
  if (!config.domain) throw new Error('Primary DNS domain was not resolved');

  for (const port of [5353, 53]) {
    const portArg = port === 5353 ? ' -p 5353' : '';
    const result = run(`dig @${serverIp}${portArg} ${config.domain}. SOA +short +time=3`, {
      timeoutMs: 5_000,
    });
    if (!result.ok || result.stdout.trim().length === 0) {
      throw new Error(`Secondary DNS at ${serverIp}:${port} did not return the replicated SOA`);
    }
  }

  logger.success('Secondary DNS healthy (replicated Knot zone + Unbound)');
}

export default defineHook<KnotUnboundSecondaryConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  optional: [],
  handler: async ({ config, systems, logger }) =>
    secondaryHealthCheck({ run: execRunner, config, systems, logger }),
});
