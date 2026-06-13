/**
 * DNS registration ledger operations
 * (designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md B2/B3).
 *
 * The capability loader records every successful
 * dns_registrar.registerHost here; the run-hook path reads the ledger
 * back to feed a provider's `refresh_registrations` hook, and `celilo
 * dns registrations` lists it for the operator. Row lifecycle is FK
 * cascade — registrations die with their provider or consumer module.
 */

import type { DnsRegistrarCapability, HookResult } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { dnsRegistrations } from '../db/schema';

export interface DnsRegistrationRow {
  fqdn: string;
  /** null = the provider auto-detected the request's source IP. */
  ip: string | null;
  providerModuleId: string;
  consumerModuleId: string;
  registeredAt: Date;
  refreshedAt: Date | null;
}

export function listDnsRegistrations(
  db: DbClient,
  options: { providerModuleId?: string } = {},
): DnsRegistrationRow[] {
  const query = db
    .select({
      fqdn: dnsRegistrations.fqdn,
      ip: dnsRegistrations.ip,
      providerModuleId: dnsRegistrations.providerModuleId,
      consumerModuleId: dnsRegistrations.consumerModuleId,
      registeredAt: dnsRegistrations.registeredAt,
      refreshedAt: dnsRegistrations.refreshedAt,
    })
    .from(dnsRegistrations);
  const rows = options.providerModuleId
    ? query.where(eq(dnsRegistrations.providerModuleId, options.providerModuleId)).all()
    : query.all();
  return rows;
}

export function recordDnsRegistration(
  db: DbClient,
  registration: {
    providerModuleId: string;
    consumerModuleId: string;
    fqdn: string;
    ip: string | null;
  },
): void {
  db.insert(dnsRegistrations)
    .values({
      providerModuleId: registration.providerModuleId,
      consumerModuleId: registration.consumerModuleId,
      fqdn: registration.fqdn,
      ip: registration.ip,
      registeredAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [dnsRegistrations.providerModuleId, dnsRegistrations.fqdn],
      set: {
        consumerModuleId: registration.consumerModuleId,
        ip: registration.ip,
        registeredAt: new Date(),
      },
    })
    .run();
}

/** Stamp every row of a provider as refreshed (successful refresh hook). */
export function stampDnsRegistrationsRefreshed(db: DbClient, providerModuleId: string): void {
  db.update(dnsRegistrations)
    .set({ refreshedAt: new Date() })
    .where(eq(dnsRegistrations.providerModuleId, providerModuleId))
    .run();
}

/**
 * Wrap a dns_registrar interface so successful registerHost calls are
 * recorded in the ledger. Failures and MissingProviderInputError
 * interview throws pass through untouched — only a confirmed
 * registration earns a row.
 */
export function withDnsRegistrationLedger(
  registrar: DnsRegistrarCapability,
  ctx: { db: DbClient; providerModuleId: string; consumerModuleId: string },
): DnsRegistrarCapability {
  return {
    ...registrar,
    async registerHost(request): Promise<HookResult> {
      const result = await registrar.registerHost(request);
      if (result.success && request.fqdn) {
        recordDnsRegistration(ctx.db, {
          providerModuleId: ctx.providerModuleId,
          consumerModuleId: ctx.consumerModuleId,
          fqdn: request.fqdn,
          ip: request.ip ?? null,
        });
      }
      return result;
    },
  };
}
