/**
 * `celilo system migrate` — apply pending DB migrations (ISS-0100).
 *
 * Drizzle's migrator is the single migration mechanism; createDbClient already
 * auto-migrates on open, so this command is the explicit, operator-visible
 * entrypoint the .deb postinst and celilo-mgmt deploy call. Idempotent: a
 * current DB reports "up to date".
 */

import type { Database } from 'bun:sqlite';
import { defineEvents, openBus } from '@celilo/event-bus';
import { getEventBusPath } from '../../config/paths';
import { getDb } from '../../db/client';
import { runMigrationsOn } from '../../db/migrate';
import { findSchemaDrift } from '../../db/schema-introspection';
import { ensureBackupSweepSubscriber } from '../../services/backup-sweep';
import { ensureOperationsSweepSubscriber } from '../../services/module-operations';
import type { CommandResult } from '../types';

/**
 * Arm celilo's own housekeeping subscribers.
 *
 * Here because this command is what the .deb postinst runs on every apt
 * upgrade — the one moment guaranteed to happen after new CLI code lands.
 * A subscriber registered only from module install/update would not appear
 * until some module happened to be touched next, which can be weeks and
 * looks exactly like a feature that shipped and silently does nothing.
 *
 * Best-effort: a bus that can't be opened must not fail a schema migration.
 */
function ensureCoreSubscribers(): void {
  try {
    const bus = openBus({ dbPath: getEventBusPath(), events: defineEvents({}) });
    try {
      ensureOperationsSweepSubscriber(bus);
      // The backup sweep is armed here for the same reason, plus a sharper one:
      // its row already exists on every deployed fleet, carrying the 60s bus
      // default that made scheduled backups impossible. Correcting the default
      // in code does nothing until something re-registers, and module
      // install/update can be weeks away. This is the upgrade path.
      //
      // This also re-arms a sweep an operator paused by hand. Deliberate: the
      // pause exists only because staging leaked, and the reaper that stops it
      // leaking ships in this same binary.
      ensureBackupSweepSubscriber(bus);
    } finally {
      bus.close();
    }
  } catch {
    // Nothing to do — the next module install/update arms it.
  }
}

function countApplied(sqlite: Database): number {
  try {
    const row = sqlite
      .query<{ c: number }, []>('SELECT COUNT(*) AS c FROM `__drizzle_migrations`')
      .get();
    return row?.c ?? 0;
  } catch {
    return 0;
  }
}

export async function handleSystemMigrate(): Promise<CommandResult> {
  // getDb() auto-migrates on open; do it inside try so an existing DB that
  // predates the drizzle-authoritative change fails with an actionable message
  // instead of a raw migrator error.
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      error: `Migration failed: ${msg}\n\nIf this DB predates the drizzle-authoritative migration change, it needs a one-time remediation (stamp \`__drizzle_migrations\` to the latest migration + create any missing table) before the migrator can run cleanly — see ISS-0100.`,
    };
  }

  const sqlite = db.$client;
  const before = countApplied(sqlite);
  try {
    runMigrationsOn(db); // idempotent re-assert
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
  const applied = countApplied(sqlite) - before;

  const drift = findSchemaDrift(sqlite);
  if (drift.missingTables.length > 0 || drift.missingColumns.length > 0) {
    const missing = [...drift.missingTables, ...drift.missingColumns].join(', ');
    return {
      success: false,
      error: `Schema still behind after migrate — missing: ${missing}. This DB likely needs one-time remediation — see ISS-0100.`,
    };
  }

  ensureCoreSubscribers();

  const lines = [
    applied > 0 ? `Applied ${applied} migration(s).` : 'Schema already up to date.',
    `Schema current: ${drift.tableCount} tables.`,
  ];
  return { success: true, message: lines.join('\n') };
}
