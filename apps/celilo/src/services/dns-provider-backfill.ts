/**
 * Deploy-time DNS backfill for a freshly-deployed `dns_internal` provider.
 *
 * Event deliveries bind at emit time, so a provider that deploys late never
 * receives the `system.created` events of systems that came up before it. This
 * backfill closes that gap: when a `dns_internal` provider deploys, it registers
 * every currently-deployed system in its zones by invoking its OWN
 * `on_system_event` hook once per host. The ongoing case (a system deploying
 * AFTER the provider) is handled by the provider's `system.created.*`
 * subscription. See v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md.
 *
 * All DNS mechanics (which zones, register vs delete) live in the module's
 * hook; this file only decides WHICH hosts and invokes the hook. That is the
 * D5 division of labour: celilo owns host inventory, the module owns DNS.
 */

import type { HookLogger } from '@celilo/capabilities';
import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { capabilities as capabilitiesTable, modules } from '../db/schema';
import { runNamedHook } from '../hooks/run-named-hook';
import type { HookName } from '../hooks/types';
import { getModuleSystems } from './deployed-systems';

/** True when `moduleId` provides the `dns_internal` capability. */
export function isDnsInternalProvider(moduleId: string, db: DbClient): boolean {
  const row = db
    .select()
    .from(capabilitiesTable)
    .where(
      and(
        eq(capabilitiesTable.capabilityName, 'dns_internal'),
        eq(capabilitiesTable.moduleId, moduleId),
      ),
    )
    .get();
  return Boolean(row);
}

/**
 * Register every currently-deployed system in the just-deployed provider's
 * zones, via its `on_system_event` hook (`op: register`). Includes the provider
 * itself, so the provider's own record exists even in daemonless contexts where
 * no dispatcher delivers its `system.created` event.
 *
 * Attempts every host, then throws an aggregated error if any failed (no
 * surprises; v2/issues/ISS-0004) — one bad host doesn't abort the rest.
 */
export async function backfillProviderDns(
  moduleId: string,
  db: DbClient,
  logger: HookLogger,
): Promise<void> {
  logger.info(`dns_internal provider '${moduleId}' deployed — backfilling DNS for all systems`);

  const deployed = db.select().from(modules).all();
  const failures: string[] = [];

  // One register per deployed system across all modules — a module with N
  // hosts backfills N records (v2/MODULE_SYSTEMS_ADDRESSING.md).
  for (const mod of deployed) {
    for (const sys of getModuleSystems(mod.id, db)) {
      const result = await runNamedHook(moduleId, 'on_system_event' as HookName, db, logger, {
        inputs: { hostname: sys.hostname, target_ip: sys.ipv4_address, op: 'register' },
      });
      if (!result.success && !result.notDefined) {
        failures.push(`${sys.hostname} (${mod.id}): ${result.error ?? 'unknown error'}`);
      }
    }
  }

  if (failures.length > 0) {
    throw new Error(`DNS backfill failed for ${failures.length} host(s): ${failures.join('; ')}`);
  }
}
