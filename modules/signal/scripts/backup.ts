/**
 * Signal on_backup.
 *
 * signal-cli's data directory IS the device identity. Losing it does not mean
 * "reinstall and carry on" — it means the link is gone, the operator re-scans a
 * QR code, and every contact sees a safety-number change. So it is backed up
 * from day one rather than added after the first loss.
 *
 * ⚠️ Hook inputs live directly on the context — there is no `ctx.inputs`.
 * This hook read `inputs.backup_dir` and threw on its first statement every
 * single run, so signal never once backed up despite being scheduled daily
 * (#619). `TypedHookContext` carries an `[key: string]: unknown` index
 * signature, so the wrong shape type-checked cleanly and only failed at
 * runtime. The same mistake is documented against three other modules
 * (`technitium`, `knot-unbound-internal`, `namecheap`) — this one just did not
 * follow them.
 *
 * The work lives in `captureSignalData` behind injected deps so it can be
 * tested without SSH; the hook is the thin adapter that reads the context.
 */

import { statSync } from 'node:fs';
import {
  type RemoteTarget,
  type Runner,
  defineHook,
  execRunner,
  streamBackup,
} from '@celilo/capabilities';
import type { SignalConfig } from '../celilo/types';

const SIGNAL_DATA_DIR = '/var/lib/signal-cli';

/** Bump when signal-cli's on-disk layout changes incompatibly, so a restore refuses. */
export const SIGNAL_BACKUP_SCHEMA = 'signal-cli-1';

export interface CaptureDeps {
  target: RemoteTarget & { hostname?: string };
  backupDir: string;
  logger: { info: (msg: string) => void };
  run?: Runner;
  /** Size of the written artifact. Injected so a test needs no real file. */
  sizeOf?: (path: string) => number;
}

export function captureSignalData(deps: CaptureDeps) {
  const { target, backupDir, logger, run = execRunner } = deps;
  const sizeOf = deps.sizeOf ?? ((path: string) => statSync(path).size);

  const artifact = `${backupDir}/signal-cli-data.tar.gz`;

  logger.info(`Capturing signal-cli link state from ${target.hostname ?? 'signal'}`);
  const result = streamBackup(target, `tar -czf - -C ${SIGNAL_DATA_DIR} .`, artifact, run);
  if (!result.ok) {
    throw new Error(`Failed to capture signal-cli data: ${result.stderr || result.stdout}`);
  }

  return {
    artifact_count: 1,
    size_bytes: sizeOf(artifact),
    schema_version: SIGNAL_BACKUP_SCHEMA,
  };
}

export default defineHook<SignalConfig, [], [], 'on_backup'>({
  hook: 'on_backup',
  requires: [],
  handler: async (ctx) => {
    const target = ctx.systems[0];
    if (!target) throw new Error('No deployed system found for signal');

    // Guarded rather than trusted: the cast cannot fail, so without this the
    // absence of an input surfaces as a TypeError deep in the capture instead
    // of as a statement about what is missing.
    const backupDir = ctx.backup_dir as string;
    if (!backupDir) throw new Error('No backup_dir provided');

    return captureSignalData({ target, backupDir, logger: ctx.logger });
  },
});
