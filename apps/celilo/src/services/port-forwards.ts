/**
 * Port-forward registry — the DB-backed `PortForwardStore` (openspec/changes/unified-management-no-ssh/proposal.md).
 *
 * The shared-core desired-state store for the `firewall` capability. The
 * capability-loader constructs one of these and injects it into the firewall
 * provider factory, so `exposeService`/`unexposeService` become register/
 * unregister and the provider's converge renders the complete ruleset from
 * `list(firewallIp)` and applies it atomically (`iptables-restore`). Replaces
 * "read the box back with `iptables -L`" as the source of truth.
 */

import type { PortForward, PortForwardStore, Protocol } from '@celilo/capabilities';
import { and, eq, isNull } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { portForwards } from '../db/schema';

/** NULL-aware match on the optional ingress IP (SQLite treats NULL as distinct). */
function ingressMatch(ingressIp: string | undefined) {
  return ingressIp ? eq(portForwards.ingressIp, ingressIp) : isNull(portForwards.ingressIp);
}

export function buildPortForwardStore(db: DbClient): PortForwardStore {
  return {
    list(firewallIp: string): PortForward[] {
      return db
        .select()
        .from(portForwards)
        .where(eq(portForwards.firewallIp, firewallIp))
        .all()
        .map((r) => ({
          internalIp: r.internalIp,
          port: r.port,
          protocol: r.protocol,
          ingressIp: r.ingressIp ?? undefined,
          description: r.description,
        }));
    },

    add(firewallIp: string, forward: PortForward): void {
      // Idempotent upsert: delete any existing row for this exact tuple, then
      // insert. Matches buildRouteOps' delete-then-insert (keeps the operation
      // atomic w.r.t. the unique index, and NULL-aware on ingress_ip).
      db.delete(portForwards)
        .where(
          and(
            eq(portForwards.firewallIp, firewallIp),
            eq(portForwards.internalIp, forward.internalIp),
            eq(portForwards.port, forward.port),
            eq(portForwards.protocol, forward.protocol),
            ingressMatch(forward.ingressIp),
          ),
        )
        .run();
      db.insert(portForwards)
        .values({
          firewallIp,
          internalIp: forward.internalIp,
          port: forward.port,
          protocol: forward.protocol,
          ingressIp: forward.ingressIp ?? null,
          description: forward.description,
        })
        .run();
    },

    remove(
      firewallIp: string,
      internalIp: string,
      port: number,
      protocol: Protocol,
      ingressIp?: string,
    ): void {
      db.delete(portForwards)
        .where(
          and(
            eq(portForwards.firewallIp, firewallIp),
            eq(portForwards.internalIp, internalIp),
            eq(portForwards.port, port),
            eq(portForwards.protocol, protocol),
            ingressMatch(ingressIp),
          ),
        )
        .run();
    },
  };
}
