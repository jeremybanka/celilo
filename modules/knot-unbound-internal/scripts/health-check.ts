import { defineHook } from '@celilo/capabilities';
import type { DnsInternalConfig } from '../celilo/types';

export default defineHook<DnsInternalConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  optional: [],
  handler: async ({ config, logger }) => {
    const serverIp = String(
      (config as unknown as Record<string, unknown>).target_ip ?? '',
    ).split('/')[0];

    if (!serverIp) {
      throw new Error('No target_ip configured');
    }

    const zone = config.primary_zone ?? '';
    const url = `http://${serverIp}:5380/`;
    void url;

    logger.info(`Checking Knot DNS at ${serverIp}:5353 for zone ${zone}`);

    const { execSync } = await import('node:child_process');
    try {
      execSync(`dig @${serverIp} -p 5353 ${zone}. SOA +short +time=3`, {
        timeout: 5_000,
        stdio: 'pipe',
      });
    } catch {
      throw new Error(`Knot DNS at ${serverIp}:5353 is not responding`);
    }

    logger.info(`Checking Unbound at ${serverIp}:53`);
    try {
      execSync(`dig @${serverIp} ${zone}. SOA +short +time=3`, {
        timeout: 5_000,
        stdio: 'pipe',
      });
    } catch {
      throw new Error(`Unbound at ${serverIp}:53 is not responding`);
    }

    logger.success(`DNS server healthy (Knot:5353 + Unbound:53)`);
  },
});
