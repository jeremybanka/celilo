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

import { applyRenderedConfig, defineCapabilityFunction, execRunner } from '@celilo/capabilities';
import type { DnsInternalCapability, HookLogger, Runner } from '@celilo/capabilities';
import type { KnotUnboundInternalConfig } from '../celilo/types';
import {
  buildAddUpdateLine,
  buildDeleteRrsetUpdateLine,
  buildDeleteUpdateLine,
  buildNsupdateCommand,
  buildNsupdateScript,
  fqdn,
} from './nsupdate-builder';
// ViewOverrideEntry is structurally identical to @celilo/capabilities'
// `ViewOverride` ({host, ip}); using the local type avoids a hard dependency on
// an as-yet-unpublished capabilities version (ISS-0104 — modules bundle the
// published package). The reconcileViews impl still satisfies the (optional)
// capability interface structurally once capabilities republishes.
import {
  VIEWS_INCLUDE_PATH,
  type ViewOverrideEntry,
  type ZoneSubnet,
  buildUnboundViewsConfig,
} from './unbound-views-builder';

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
   * openspec/specs/internal-dns-split-horizon/spec.md). When a record request omits
   * `zone`, the host is longest-suffix-matched across `[zone, ...zones]` so
   * the nsupdate `zone` line names the right authority (a mismatched zone
   * yields NOTAUTH). Optional; absent = single-zone behaviour.
   */
  zones?: string[];
  /**
   * Segmented zones (dmz/app/secure) with their client subnets, for source-based
   * split-horizon views (ISS-0156). Each becomes an Unbound `view:` matched on
   * its subnet. Empty = no views (the provider still serves the natIp default to
   * everyone, unchanged). Derived from the firewall's network.<zone>.subnet.
   */
  zoneSubnets?: ZoneSubnet[];
  /**
   * Firewall zone-gateway IPs to route to a passthrough view (ISS-0156). An
   * `internal` query reaching this dmz resolver is NAT'd to the firewall's
   * zone-gateway address, which sits inside a protected subnet and would
   * otherwise match that zone's view; a /32 passthrough sends it to the natIp
   * default instead. Derived from network.<zone>.gateway.
   */
  gatewayIps?: string[];
  /** Independently hosted Unbound secondary that receives the same view file. */
  secondaryServerIp?: string;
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
  const {
    run,
    serverIp,
    zone,
    zones,
    zoneSubnets,
    gatewayIps,
    secondaryServerIp,
    tsigKey,
    logger,
  } = deps;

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
      // `registerRecord` is a convergence operation, not an append operation.
      // Delete the existing host/type RRset before adding the desired value so
      // an address change cannot leave both the old and new answers behind.
      // Both updates are sent in one RFC 2136 transaction, so Knot applies the
      // replacement atomically.
      execNsupdate(targetZone, [buildDeleteRrsetUpdateLine(request), buildAddUpdateLine(request)]);
    },

    async deleteRecord(request) {
      const targetZone = resolveZone(request.host, request.zone);
      logger.info(`Deleting ${request.type} ${fqdn(request.host)} from zone ${targetZone}`);
      execNsupdate(targetZone, [buildDeleteUpdateLine(request)]);
    },

    // Source-based split-horizon (ISS-0156). The natIp default stays in Knot
    // (registerRecord/nsupdate above); this renders the COMPLETE set of in-zone
    // overrides into Unbound's view include and reloads — durably (persistent
    // config survives reboot, unlike runtime `unbound-control` data) and as the
    // single writer (the passed set is authoritative). SSHes to the resolver,
    // matching the firewall capability's pattern (the function runs on the
    // orchestrator; Unbound's control surface is host-local).
    async reconcileViews(overrides: ViewOverrideEntry[]): Promise<void> {
      const subnets = zoneSubnets ?? [];
      const config = buildUnboundViewsConfig(subnets, overrides, gatewayIps ?? []);
      logger.info(
        `Reconciling ${overrides.length} Unbound view override(s) across ${subnets.length} zone view(s) on ${serverIp}`,
      );
      // Converge the rendered views include: write it, validate the WHOLE unbound
      // config, reload (fall back to restart), and roll back on failure — all
      // owned by applyRenderedConfig. Replaces the base64+JSON.stringify SSH
      // script (the primitive ships content newline-safe via stdin).
      const targets = [serverIp, secondaryServerIp].filter(
        (ip): ip is string => typeof ip === 'string' && ip.length > 0,
      );
      for (const targetIp of targets) {
        const result = applyRenderedConfig({
          target: { ipv4_address: targetIp },
          path: VIEWS_INCLUDE_PATH,
          content: config,
          validate: 'unbound-checkconf',
          apply: 'systemctl reload unbound 2>/dev/null || systemctl restart unbound',
          runner: run,
          timeoutMs: 15_000,
        });
        if (!result.ok) {
          throw new Error(
            `Unbound view reconcile failed on ${targetIp}: ${result.stderr || result.stdout || 'unknown'}`,
          );
        }
      }
    },
  };
}

export default defineCapabilityFunction<
  'dns_internal',
  KnotUnboundInternalConfig,
  DnsInternalSecrets
>({
  capability: 'dns_internal',
  handler: ({ config, secrets, systems, logger }) => {
    const cfg = config as unknown as Record<string, unknown>;
    // The knot server's own host (openspec/specs/module-systems-addressing/spec.md).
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

    // Segmented-zone subnets for source-based split-horizon views (ISS-0156).
    // Derived from the firewall's network.<zone>.subnet via source:system vars;
    // a zone with no configured subnet is simply omitted (no view).
    const zoneSubnets: ZoneSubnet[] = [];
    if (config.dmz_subnet) zoneSubnets.push({ zone: 'dmz', subnet: config.dmz_subnet });
    if (config.app_subnet) zoneSubnets.push({ zone: 'app', subnet: config.app_subnet });
    if (config.secure_subnet) zoneSubnets.push({ zone: 'secure', subnet: config.secure_subnet });

    // Firewall zone-gateway IPs (ISS-0156): an `internal` query reaching this dmz
    // resolver is NAT'd to the firewall's zone-gateway address, which would match
    // that zone's view; route those to a passthrough → natIp instead.
    const gatewayIps = [config.dmz_gateway, config.app_gateway, config.secure_gateway].filter(
      (g): g is string => typeof g === 'string' && g.length > 0,
    );

    return createKnotDnsInternal({
      run: execRunner,
      serverIp,
      zone: config.domain ?? '',
      zones,
      zoneSubnets,
      gatewayIps,
      secondaryServerIp: config.secondary_ip,
      tsigKey: secrets.tsig_key,
      logger,
    });
  },
});
