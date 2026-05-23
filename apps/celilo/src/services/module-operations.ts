/**
 * Module-operations tracking — used by `checkInFlight()` to refuse a
 * backup or restore while another module operation (deploy, uninstall,
 * backup, restore) is active.
 *
 * Lifecycle:
 *   const opId = startOperation('homebridge', 'deploy');
 *   try {
 *     ...work...
 *     completeOperation(opId);
 *   } catch (err) {
 *     failOperation(opId, err);
 *     throw err;
 *   }
 *
 * Rows with status='in_progress' whose pid is no longer alive are
 * treated as abandoned (the process crashed before the completion
 * update landed) and ignored by `checkInFlight()`. This keeps a single
 * Ctrl-C from wedging the system, at the cost of leaving stale rows in
 * the table; a future cleanup command can sweep them.
 */

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { type ModuleOperation, type ModuleOperationKind, moduleOperations } from '../db/schema';

/**
 * Insert an in-progress row for an operation. Returns the operation id
 * that must be passed to completeOperation/failOperation.
 */
export function startOperation(moduleId: string, operation: ModuleOperationKind): string {
  const db = getDb();
  const id = randomUUID();
  db.insert(moduleOperations)
    .values({
      id,
      moduleId,
      operation,
      status: 'in_progress',
      pid: process.pid,
    })
    .run();
  return id;
}

export function completeOperation(operationId: string): void {
  const db = getDb();
  db.update(moduleOperations)
    .set({ status: 'completed', completedAt: new Date() })
    .where(eq(moduleOperations.id, operationId))
    .run();
}

export function failOperation(operationId: string, error: unknown): void {
  const db = getDb();
  const message = error instanceof Error ? error.message : String(error);
  db.update(moduleOperations)
    .set({ status: 'failed', completedAt: new Date(), errorMessage: message })
    .where(eq(moduleOperations.id, operationId))
    .run();
}

/**
 * True if the OS still has a process with the given pid. `kill(pid, 0)`
 * sends no signal but throws ESRCH if the process is gone — the standard
 * idiom for liveness on POSIX.
 */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface InFlightConflict {
  operation: ModuleOperation;
  /** A short, operator-readable description: "deploy of homebridge (pid 12345)". */
  describe: string;
}

/**
 * Returns rows that genuinely look in-flight: status='in_progress' AND
 * the originating process is still alive. Abandoned rows (process gone)
 * are excluded so a stale Ctrl-C doesn't block future operations.
 *
 * @param excludeOperationId - operation id to exclude from the check
 *   (so an operation doesn't see itself as a conflict).
 */
export function checkInFlight(excludeOperationId?: string): InFlightConflict[] {
  const db = getDb();
  const rows = db
    .select()
    .from(moduleOperations)
    .where(eq(moduleOperations.status, 'in_progress'))
    .all();

  const conflicts: InFlightConflict[] = [];
  for (const row of rows) {
    if (excludeOperationId && row.id === excludeOperationId) continue;
    if (!isPidAlive(row.pid)) continue;
    conflicts.push({
      operation: row,
      describe: `${row.operation} of ${row.moduleId} (pid ${row.pid})`,
    });
  }
  return conflicts;
}

/**
 * Throws an InFlightError when conflicts exist. Returned error message
 * is operator-readable: it names the conflicting operation(s) and the
 * suggested retry.
 */
export class InFlightError extends Error {
  constructor(public readonly conflicts: InFlightConflict[]) {
    const list = conflicts.map((c) => `  • ${c.describe}`).join('\n');
    super(
      `Cannot start: another module operation is in progress.\n${list}\nWait for it to complete (or fail) and re-run.`,
    );
    this.name = 'InFlightError';
  }
}

/**
 * Throws InFlightError if a conflicting operation is in flight.
 * Call this BEFORE startOperation() at the entry of backup/restore
 * service functions.
 */
export function refuseIfInFlight(excludeOperationId?: string): void {
  const conflicts = checkInFlight(excludeOperationId);
  if (conflicts.length > 0) {
    throw new InFlightError(conflicts);
  }
}

/**
 * Restricted variant: refuse if any operation matching the predicate is
 * in-flight. Used by callers that want to allow some concurrent ops
 * (e.g. multiple backups across modules) but not others. Today's spec
 * doesn't need this — refuseIfInFlight() suffices — but the hook is
 * here for the future.
 */
export function refuseIfInFlightMatching(
  predicate: (op: ModuleOperation) => boolean,
  excludeOperationId?: string,
): void {
  const conflicts = checkInFlight(excludeOperationId).filter((c) => predicate(c.operation));
  if (conflicts.length > 0) {
    throw new InFlightError(conflicts);
  }
}
