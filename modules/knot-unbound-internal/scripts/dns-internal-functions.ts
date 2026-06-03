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
import type { KnotUnboundInternalConfig } from '../celilo/types';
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
  /** Primary zone — the operator-set `domain`. Always authoritative. */
  zone: string;
  /**
   * Additional zones Knot is authoritative for (multi-domain split-horizon,
   * v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md). When a record request omits
   * `zone`, the host is longest-suffix-matched across `[zone, ...zones]` so
   * the nsupdate `zone` line names the right authority (a mismatched zone
   * yields NOTAUTH). Optional; absent = single-zone behaviour.
   */
  zones?: string[];
  tsigKey: string;
  logger: HookLogger;
}

/**
 * Pick the zone a host belongs to by LONGEST registered-zone suffix match.
 * Pure. `www.celilo.computer` against `["example.net","celilo.computer"]`
 * → `celilo.computer`; an apex host equal to a zone matches it. Returns
 * undefined when no zone is a suffix of the host.
 */
export function deriveZone(host: string, zones: string[]): string | undefined {
  const bare = host.endsWith('.') ? host.slice(0, -1) : host;
  let best: string | undefined;
  for (const zone of zones) {
    if (bare === zone || bare.endsWith(`.${zone}`)) {
      if (best === undefined || zone.length > best.length) best = zone;
    }
  }
  return best;
}

export function createKnotDnsInternal(deps: CreateKnotDnsInternalDeps): DnsInternalCapability {
  const { run, serverIp, zone, zones, tsigKey, logger } = deps;

  // Full authoritative set: the primary `zone` plus any extra `zones`, deduped.
  const allZones = [...new Set([zone, ...(zones ?? [])].filter((z) => z.length > 0))];

  /**
   * Resolve the target zone for a request: explicit `request.zone` wins;
   * otherwise longest-suffix-match the host; otherwise the primary `zone`.
   * Throws when configured zones exist but none match — better a clear error
   * than an nsupdate to the wrong zone (NOTAUTH).
   */
  const resolveZone = (host: string, requestZone: string | undefined): string => {
    if (requestZone) return requestZone;
    if (allZones.length > 0) {
      const matched = deriveZone(host, allZones);
      if (matched) return matched;
      throw new Error(
        `No internal zone matches host '${host}'. Authoritative zones: ${allZones.join(', ')}`,
      );
    }
    return zone;
  };

  const execNsupdate = (targetZone: string, updates: string[]): void => {
    const script = buildNsupdateScript({ serverIp, zone: targetZone, updates });
    const cmd = buildNsupdateCommand({ keyName: 'celilo-key', keySecret: tsigKey });
    const result = run(cmd, { input: script, timeoutMs: 10_000 });
    if (!result.ok) {
      throw new Error(`nsupdate failed: ${result.stderr || result.stdout || 'unknown'}`);
    }
  };

  return {
    async registerRecord(request) {
      const targetZone = resolveZone(request.host, request.zone);
      logger.info(
        `Registering ${request.type} ${fqdn(request.host)} → ${request.value} in zone ${targetZone}`,
      );
      execNsupdate(targetZone, [buildAddUpdateLine(request)]);
    },

    async deleteRecord(request) {
      const targetZone = resolveZone(request.host, request.zone);
      logger.info(`Deleting ${request.type} ${fqdn(request.host)} from zone ${targetZone}`);
      execNsupdate(targetZone, [buildDeleteUpdateLine(request)]);
    },
  };
}

export default defineCapabilityFunction<'dns_internal', KnotUnboundInternalConfig, DnsInternalSecrets>({
  capability: 'dns_internal',
  handler: ({ config, secrets, systems, logger }) => {
    const cfg = config as unknown as Record<string, unknown>;
    // The knot server's own host (v2/MODULE_SYSTEMS_ADDRESSING.md).
    const serverIp = systems[0]?.ipv4_address ?? '';

    // managed_domains is imported from $capability:dns_registrar.domain_list
    // (variables.imports → module_configs → config). May be absent (no
    // registrar) or a JSON-encoded array depending on the storage path; coerce
    // to a string[] defensively.
    const raw = cfg.managed_domains;
    let zones: string[] = [];
    if (Array.isArray(raw)) {
      zones = raw.map(String);
    } else if (typeof raw === 'string' && raw.length > 0) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) zones = parsed.map(String);
      } catch {
        // single bare domain string
        zones = [raw];
      }
    }

    return createKnotDnsInternal({
      run: execRunner,
      serverIp,
      zone: config.domain ?? '',
      zones,
      tsigKey: secrets.tsig_key,
      logger,
    });
  },
});
