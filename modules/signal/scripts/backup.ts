/**
 * Signal on_backup.
 *
 * signal-cli's data directory IS the device identity. Losing it does not mean
 * "reinstall and carry on" — it means the link is gone, the operator re-scans a
 * QR code, and every contact sees a safety-number change. So it is backed up
 * from day one rather than added after the first loss.
 */

import { defineHook, streamBackup } from '@celilo/capabilities';
import { statSync } from 'node:fs';

const SIGNAL_DATA_DIR = '/var/lib/signal-cli';

export default defineHook({
  hook: 'on_backup',
  requires: [] as const,
  handler: async ({ systems, logger, inputs }) => {
    const target = systems[0];
    if (!target) throw new Error('No deployed system found for signal');

    const backupDir = (inputs as { backup_dir: string }).backup_dir;
    const artifact = `${backupDir}/signal-cli-data.tar.gz`;

    logger.info(`Capturing signal-cli link state from ${target.hostname}`);
    const result = streamBackup(
      target,
      `tar -czf - -C ${SIGNAL_DATA_DIR} .`,
      artifact,
    );
    if (!result.ok) {
      throw new Error(`Failed to capture signal-cli data: ${result.stderr || result.stdout}`);
    }

    return {
      artifact_count: 1,
      size_bytes: statSync(artifact).size,
      // Bump when signal-cli's on-disk layout changes incompatibly, so a
      // restore refuses rather than silently producing a broken link.
      schema_version: 'signal-cli-1',
    };
  },
});
