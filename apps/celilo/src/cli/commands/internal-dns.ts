/**
 * `celilo internal-dns handle-event [<event_id>]` — the backend worker a
 * dns_internal provider's event-bus subscription shells into.
 *
 * Why a CLI command: a module's subscription handler runs as a sandboxed
 * subprocess that must NOT import celilo backend (module scripts are copied
 * to a data dir, breaking relative imports). But registering a record needs
 * the capability loader + DB + master key. So the module handler is a thin
 * shell — `celilo internal-dns handle-event $EVENT_ID` — and the real work
 * lives here, on the backend side. See
 * v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md D5.
 *
 * Reads the event (by id arg, or $EVENT_ID from the dispatcher's env),
 * branches on system.created.* vs system.destroyed.*, and registers /
 * deregisters the host across every managed zone.
 */

import { defineEvents, openBus } from '@celilo/event-bus';
import { getEventBusPath } from '../../config/paths';
import { getDb } from '../../db/client';
import { createConsoleLogger } from '../../hooks/logger';
import {
  type SystemEventPayload,
  handleSystemCreated,
  handleSystemDestroyed,
  loadDnsInternal,
} from '../../services/internal-dns-register';
import type { CommandResult } from '../types';

const NO_SCHEMAS = defineEvents({});

function coercePayload(raw: unknown): SystemEventPayload | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.module === 'string' &&
    typeof r.hostname === 'string' &&
    typeof r.targetIp === 'string'
  ) {
    return { module: r.module, hostname: r.hostname, targetIp: r.targetIp };
  }
  return null;
}

export async function handleInternalDnsEvent(args: string[]): Promise<CommandResult> {
  // event id: explicit arg wins, else the dispatcher's EVENT_ID env.
  const idStr = args[0] ?? process.env.EVENT_ID;
  const eventId = Number(idStr);
  if (!idStr || !Number.isInteger(eventId)) {
    return {
      success: false,
      error: 'internal-dns handle-event requires an event id (arg or $EVENT_ID)',
    };
  }

  const bus = openBus({ dbPath: getEventBusPath(), events: NO_SCHEMAS });
  let type: string;
  let payload: SystemEventPayload | null;
  try {
    const event = bus.getEvent(eventId);
    if (!event) {
      return { success: false, error: `Event ${eventId} not found on the bus` };
    }
    type = event.type;
    payload = coercePayload(event.payload);
  } finally {
    bus.close();
  }

  if (!payload) {
    return {
      success: false,
      error: `Event ${eventId} (${type}) has no { module, hostname, targetIp } payload`,
    };
  }

  const db = getDb();
  const logger = createConsoleLogger(payload.module, 'internal_dns');
  const dnsInternal = await loadDnsInternal(db, logger);

  // Type is `system.created.<module>` / `system.destroyed.<module>`.
  if (type.startsWith('system.created')) {
    await handleSystemCreated(payload, db, logger, dnsInternal);
    return { success: true, message: `Registered ${payload.hostname} in internal DNS` };
  }
  if (type.startsWith('system.destroyed')) {
    await handleSystemDestroyed(payload, db, logger, dnsInternal);
    return { success: true, message: `Deregistered ${payload.hostname} from internal DNS` };
  }

  return {
    success: false,
    error: `internal-dns handle-event: unexpected event type '${type}'`,
  };
}
