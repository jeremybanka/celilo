/**
 * The device store — SQLite, one table.
 *
 * The app is the source of truth for who holds a device, so this is real state
 * and it is backed up (the module's `on_backup` archives this file). The VPN
 * provider's `registered_peers` is a projection of it, never the other way
 * around.
 *
 * Deliberately plain `bun:sqlite` with a `CREATE TABLE IF NOT EXISTS` rather
 * than a migration framework. One table, created by the only process that reads
 * it — a migration runner here would be machinery guarding a schema that has
 * never changed, and celilo has already learned that a migration step which does
 * not run on upgrade is worse than none (apt upgrade does not run DB
 * migrations, celilo#169).
 */

import { Database } from 'bun:sqlite';
import type { DeviceRecord, DeviceState } from './device';

/** The row shape SQLite gives back — snake_case, nullable columns as null. */
interface DeviceRow {
  id: string;
  person: string;
  label: string;
  public_key: string;
  address: string;
  state: string;
  failure_reason: string | null;
  created_at: string;
  revoked_at: string | null;
}

function toRecord(row: DeviceRow): DeviceRecord {
  return {
    id: row.id,
    person: row.person,
    label: row.label,
    publicKey: row.public_key,
    address: row.address,
    state: row.state as DeviceState,
    // `?? undefined` rather than keeping null: the record type says absent, and
    // a null leaking into JSON would have the UI render an empty reason box.
    failureReason: row.failure_reason ?? undefined,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? undefined,
  };
}

export class DeviceStore {
  private readonly db: Database;

  constructor(path: string) {
    this.db = new Database(path, { create: true });
    // WAL so a read during a write does not block; this app serves a UI and a
    // reconcile poll at the same time by design.
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id             TEXT PRIMARY KEY,
        person         TEXT NOT NULL,
        label          TEXT NOT NULL,
        -- UNIQUE on both: two devices sharing a key or an address is not a
        -- configuration WireGuard can route, and the database is the only place
        -- that can enforce it against two concurrent requests.
        public_key     TEXT NOT NULL UNIQUE,
        address        TEXT NOT NULL UNIQUE,
        state          TEXT NOT NULL,
        failure_reason TEXT,
        created_at     TEXT NOT NULL,
        revoked_at     TEXT
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS devices_person ON devices(person)');
  }

  /**
   * Every device, including tombstones.
   *
   * Tombstones are returned rather than filtered out because absence must never
   * mean revocation (design D6). A caller that wants only the live ones asks
   * `toListing` to split them, which makes the distinction explicit at the point
   * of use.
   */
  all(): DeviceRecord[] {
    return this.db
      .query('SELECT * FROM devices ORDER BY created_at')
      .all()
      .map((r) => toRecord(r as DeviceRow));
  }

  /** One person's devices — the scoping the UI enforces. */
  forPerson(person: string): DeviceRecord[] {
    return this.db
      .query('SELECT * FROM devices WHERE person = ? ORDER BY created_at')
      .all(person)
      .map((r) => toRecord(r as DeviceRow));
  }

  get(id: string): DeviceRecord | undefined {
    const row = this.db.query('SELECT * FROM devices WHERE id = ?').get(id);
    return row ? toRecord(row as DeviceRow) : undefined;
  }

  /** Addresses that must not be handed out again — live AND tombstoned. */
  takenAddresses(): string[] {
    return (this.db.query('SELECT address FROM devices').all() as { address: string }[]).map(
      (r) => r.address,
    );
  }

  insert(device: DeviceRecord): void {
    this.db
      .query(
        `INSERT INTO devices
           (id, person, label, public_key, address, state, failure_reason, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        device.id,
        device.person,
        device.label,
        device.publicKey,
        device.address,
        device.state,
        device.failureReason ?? null,
        device.createdAt,
        device.revokedAt ?? null,
      );
  }

  /** Persist a transitioned record. Only lifecycle fields can change. */
  update(device: DeviceRecord): void {
    this.db
      .query('UPDATE devices SET state = ?, failure_reason = ?, revoked_at = ? WHERE id = ?')
      .run(device.state, device.failureReason ?? null, device.revokedAt ?? null, device.id);
  }

  close(): void {
    this.db.close();
  }
}
