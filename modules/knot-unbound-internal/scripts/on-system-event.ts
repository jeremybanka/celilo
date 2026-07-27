/**
 * knot-unbound-internal on_system_event hook (openspec/specs/internal-dns-split-horizon/spec.md D5).
 *
 * celilo's event bridge invokes this hook once per host when a
 * `system.created` / `system.destroyed` event needs handling and this resolver
 * is the deployed `dns_internal` provider. The bridge owns the cross-module
 * concerns — which module is the provider, and (for backfill) the full host
 * inventory — and passes the host's identity as inputs:
 *
 *   inputs: { hostname, target_ip, op }   op ∈ "register" | "deregister"
 *
 * This hook owns only the DNS MECHANICS: register/deregister `<hostname>` as an
 * A record (via nsupdate/TSIG behind the injected capability) across every zone
 * this resolver is authoritative for. The zone set is the module's OWN config,
 * so the hook never reaches into celilo state. The `dns_internal` capability is
 * injected (this module provides it; the loader hands a provider its own
 * capability).
 */

import { defineHook } from '@celilo/capabilities';
import type { DnsInternalCapability, HookLogger } from '@celilo/capabilities';
import type { KnotUnboundInternalConfig } from '../celilo/types';

/** Whether the host is being added (system.created) or removed (system.destroyed). */
export type SystemEventOp = 'register' | 'deregister';

export interface KnotSystemEventDeps {
  config: KnotUnboundInternalConfig;
  inputs: { hostname?: string; target_ip?: string; op?: SystemEventOp };
  capabilities: { dns_internal?: DnsInternalCapability };
  logger: HookLogger;
}

/**
 * The zones this resolver is authoritative for: `domain` ∪ `managed_domains`,
 * deduped. Pure — reads only the module's own config.
 *
 * NOTE: `domain` is the resolver's standalone anchor zone, NOT a privileged
 * "primary" — there is no DNS-precedence primary (D3). The lingering
 * primary-domain concept is being removed (v2/issues/ISS-0003); once it lands
 * the zone set is just `managed_domains`.
 */
export function authoritativeZones(config: KnotUnboundInternalConfig): string[] {
  const zones: string[] = [];
  if (typeof config.domain === 'string' && config.domain.length > 0) {
    zones.push(config.domain);
  }
  // `managed_domains` is an imported capability var, generated as `unknown`
  // (v2/issues/ISS-0006); narrow it here until codegen types imports.
  for (const d of asStringArray(config.managed_domains)) {
    zones.push(d);
  }
  return [...new Set(zones)];
}

/**
 * Narrow an untyped import to `string[]`: arrays pass through; a JSON-stringified
 * array is parsed. Disappears once imports are typed from the provider's
 * data_schema (v2/issues/ISS-0006).
 */
function asStringArray(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string' && raw.length > 0
      ? tryJsonArray(raw)
      : [];
  return arr.filter((d): d is string => typeof d === 'string' && d.length > 0);
}

function tryJsonArray(raw: string): unknown[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [raw];
  } catch {
    return [raw];
  }
}

export async function knotOnSystemEvent(deps: KnotSystemEventDeps): Promise<void> {
  const { config, inputs, capabilities, logger } = deps;

  // This module IS the dns_internal provider; the loader injects the provider
  // its own capability. Absence is a framework invariant violation, not a
  // benign condition — fail loudly (no-surprises; v2/issues/ISS-0004).
  const dns = capabilities.dns_internal;
  if (!dns) {
    throw new Error(
      'on_system_event: dns_internal capability was not injected — the provider cannot manage records. Framework invariant violation.',
    );
  }

  const { hostname, target_ip: ip, op } = inputs;
  if (!hostname || !ip) {
    throw new Error(
      `on_system_event: missing required input (hostname=${hostname}, target_ip=${ip}).`,
    );
  }
  if (op !== 'register' && op !== 'deregister') {
    throw new Error(`on_system_event: invalid op '${op}' (expected register | deregister).`);
  }

  const zones = authoritativeZones(config);
  if (zones.length === 0) {
    // No authoritative zones means no dns_registrar is deployed AND no
    // standalone `domain` is set. The registrar is OPTIONAL (a resolver can
    // stand alone on an internal-only network), so "nothing to register" is a
    // legitimate state, not a failure — skip quietly (no-surprises case 2;
    // v2/issues/ISS-0004).
    logger.info('No authoritative zones configured — nothing to (de)register');
    return;
  }

  const failures: string[] = [];
  for (const zone of zones) {
    // System identity records live under a dedicated `infra` label so they
    // can never collide with public service hostnames (public_web FQDNs like
    // `www.<domain>`). caddy's LXC hostname is operator-set and is naturally
    // `www`; without this namespace its system record (`www.<domain>` →
    // caddy's DMZ IP) clobbers the natIp record public_web needs for LAN
    // devices. See apps/celilo/designs/SYSTEM_DNS_INFRA_NAMESPACE.md (ISS-0101).
    const fqdn = `${hostname}.infra.${zone}`;
    try {
      if (op === 'deregister') {
        await dns.deleteRecord({ host: fqdn, type: 'A', value: ip });
        logger.success(`Removed DNS: ${fqdn}`);
      } else {
        await dns.registerRecord({ host: fqdn, type: 'A', value: ip });
        logger.success(`Registered DNS: ${fqdn} → ${ip}`);
      }
    } catch (error) {
      failures.push(`${fqdn}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Surface per-zone failures loudly so the event-bus retry (max_attempts)
  // kicks in and the operator sees them, rather than a silent partial success
  // (no-surprises; v2/issues/ISS-0004). Attempt every zone first, then throw.
  if (failures.length > 0) {
    throw new Error(
      `on_system_event: DNS ${op} failed for ${failures.length}/${zones.length} zone(s): ${failures.join('; ')}`,
    );
  }
}

export default defineHook<KnotUnboundInternalConfig, [], ['dns_internal'], 'on_system_event'>({
  hook: 'on_system_event',
  requires: [],
  // dns_internal is this module's OWN capability — `optional` so the pre-flight
  // gate never blocks the provider from consuming itself. (The handler still
  // throws if it wasn't injected — that would be a framework bug.)
  optional: ['dns_internal'],
  // Dynamic inputs (hostname, target_ip, op) are spread onto the context as
  // top-level fields by the executor — there is no `ctx.inputs`. Read them off
  // the context and assemble the typed deps. (A typed ctx.inputs is ISS-0001.)
  handler: async (ctx) =>
    knotOnSystemEvent({
      config: ctx.config,
      inputs: {
        hostname: ctx.hostname as string | undefined,
        target_ip: ctx.target_ip as string | undefined,
        op: ctx.op as SystemEventOp | undefined,
      },
      capabilities: ctx.capabilities,
      logger: ctx.logger,
    }),
});
