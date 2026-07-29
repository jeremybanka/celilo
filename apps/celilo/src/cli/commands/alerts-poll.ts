/**
 * `celilo alerts poll` — read replies off every bidirectional transport once.
 *
 * Runs far more often than the five-minute sweep: "I texted ack and nothing
 * happened" is the experience this exists to prevent. Registered on
 * `timer.tick.5m` like the sweep, but also safe to run by hand or from a
 * tighter loop.
 *
 * The receive cursor is persisted in system config rather than memory, so a
 * restart resumes where it left off instead of re-reading or skipping.
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { systemConfig } from '../../db/schema';
import { makeReceiver, pollInbound } from '../../services/alerting/inbound-poller';
import { loadNotificationTransport } from '../../services/alerting/transport-loader';
import type { CommandResult } from '../types';

const CURSOR_PREFIX = 'alerting.inbound_cursor.';

function readCursor(db: ReturnType<typeof getDb>, transportModuleId: string): string | null {
  const key = `${CURSOR_PREFIX}${transportModuleId}`;
  const row = db.select().from(systemConfig).where(eq(systemConfig.key, key)).get();
  return row?.value ?? null;
}

function writeCursor(
  db: ReturnType<typeof getDb>,
  transportModuleId: string,
  cursor: string | null,
): void {
  const key = `${CURSOR_PREFIX}${transportModuleId}`;
  if (cursor === null) return;
  const existing = db.select().from(systemConfig).where(eq(systemConfig.key, key)).get();
  if (existing) {
    db.update(systemConfig).set({ value: cursor }).where(eq(systemConfig.key, key)).run();
  } else {
    db.insert(systemConfig)
      .values({
        key,
        value: cursor,
        description: `Inbound receive cursor for ${transportModuleId}`,
      })
      .run();
  }
}

export async function handleAlertsPoll(): Promise<CommandResult> {
  const db = getDb();
  const report = await pollInbound(db, {
    receiveFrom: makeReceiver(db),
    readCursor: (t) => readCursor(db, t),
    writeCursor: (t, c) => writeCursor(db, t, c),
    now: () => new Date(),
    transportFor: (route) => loadNotificationTransport(db, route.transportModuleId),
  });

  // Rejections are worth surfacing rather than counting silently: a run of
  // them means someone is replying and not being heard, which looks identical
  // to the alerting system being broken.
  const parts = [
    `${report.transportsPolled} transport(s)`,
    `${report.messagesRead} message(s)`,
    `${report.acked} acked`,
  ];
  if (report.rejected > 0) parts.push(`${report.rejected} rejected`);
  if (report.ignored > 0) parts.push(`${report.ignored} from unknown senders`);
  if (report.broadcast > 0) parts.push(`${report.broadcast} told someone has it`);

  return { success: true, message: `inbound poll: ${parts.join(', ')}` };
}
