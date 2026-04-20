/**
 * dns_internal Capability Functions — Knot DNS backend
 *
 * Uses RFC 2136 DNS UPDATE (nsupdate) with TSIG authentication to add/remove
 * records in the Knot authoritative zone. Knot listens on port 5353; nsupdate
 * is available in the management container via the dnsutils package.
 */

import { execSync } from 'node:child_process';
import { defineCapabilityFunction } from '@celilo/capabilities';
import type { DnsInternalConfig } from '../celilo/types';

interface DnsInternalSecrets {
  tsig_key: string;
  [key: string]: string;
}

function fqdn(name: string): string {
  return name.endsWith('.') ? name : `${name}.`;
}

function nsupdate(serverIp: string, zone: string, tsigKey: string, updates: string[]): void {
  const script = [
    `server ${serverIp} 5353`,
    `zone ${fqdn(zone)}`,
    ...updates,
    'send',
    '',
  ].join('\n');

  try {
    execSync(`nsupdate -y hmac-sha256:celilo-key:${tsigKey}`, {
      input: script,
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string; stdout?: string };
    throw new Error(`nsupdate failed: ${e.stderr || e.stdout || String(err)}`);
  }
}

export default defineCapabilityFunction<'dns_internal', DnsInternalConfig, DnsInternalSecrets>({
  capability: 'dns_internal',
  handler: ({ config, secrets, logger }) => {
    const serverIp = String(
      (config as unknown as Record<string, unknown>).target_ip ?? '',
    ).split('/')[0];

    const zone = config.primary_zone ?? '';
    const tsigKey = secrets.tsig_key;

    return {
      async registerRecord(request): Promise<void> {
        logger.info(`Registering ${request.type} ${fqdn(request.host)} → ${request.value}`);
        nsupdate(serverIp, zone, tsigKey, [
          `update add ${fqdn(request.host)} 300 ${request.type} ${request.value}`,
        ]);
      },

      async deleteRecord(request): Promise<void> {
        logger.info(`Deleting ${request.type} ${fqdn(request.host)}`);
        nsupdate(serverIp, zone, tsigKey, [
          `update delete ${fqdn(request.host)} ${request.type} ${request.value}`,
        ]);
      },
    };
  },
});
