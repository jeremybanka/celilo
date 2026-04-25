/**
 * dns_internal Capability Functions — Knot DNS backend
 *
 * Uses RFC 2136 DNS UPDATE (nsupdate) with TSIG authentication to add/remove
 * records in the Knot authoritative zone. Knot listens on port 5353; nsupdate
 * is available in the management container via the dnsutils package.
 *
 * The shell-facing work is factored through an injectable `Runner` so unit
 * tests can assert on the exact nsupdate command + stdin that would have
 * been produced.
 */

import { defineCapabilityFunction, execRunner } from '@celilo/capabilities';
import type {
  DnsInternalCapability,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { DnsInternalConfig } from '../celilo/types';
import {
  buildAddUpdateLine,
  buildDeleteUpdateLine,
  buildNsupdateCommand,
  buildNsupdateScript,
  fqdn,
} from './nsupdate-builder';

interface DnsInternalSecrets {
  tsig_key: string;
  [key: string]: string;
}

export interface CreateKnotDnsInternalDeps {
  run: Runner;
  serverIp: string;
  zone: string;
  tsigKey: string;
  logger: HookLogger;
}

export function createKnotDnsInternal(deps: CreateKnotDnsInternalDeps): DnsInternalCapability {
  const { run, serverIp, zone, tsigKey, logger } = deps;

  const execNsupdate = (updates: string[]): void => {
    const script = buildNsupdateScript({ serverIp, zone, updates });
    const cmd = buildNsupdateCommand({ keyName: 'celilo-key', keySecret: tsigKey });
    const result = run(cmd, { input: script, timeoutMs: 10_000 });
    if (!result.ok) {
      throw new Error(`nsupdate failed: ${result.stderr || result.stdout || 'unknown'}`);
    }
  };

  return {
    async registerRecord(request) {
      logger.info(`Registering ${request.type} ${fqdn(request.host)} → ${request.value}`);
      execNsupdate([buildAddUpdateLine(request)]);
    },

    async deleteRecord(request) {
      logger.info(`Deleting ${request.type} ${fqdn(request.host)}`);
      execNsupdate([buildDeleteUpdateLine(request)]);
    },
  };
}

export default defineCapabilityFunction<'dns_internal', DnsInternalConfig, DnsInternalSecrets>({
  capability: 'dns_internal',
  handler: ({ config, secrets, logger }) => {
    const serverIp = String(
      (config as unknown as Record<string, unknown>).target_ip ?? '',
    ).split('/')[0];

    return createKnotDnsInternal({
      run: execRunner,
      serverIp,
      zone: config.primary_zone ?? '',
      tsigKey: secrets.tsig_key,
      logger,
    });
  },
});
