/**
 * Signal on_restore — put the device identity back.
 *
 * The daemon is stopped first: signal-cli holds its account database open, and
 * restoring underneath a running process yields a corrupt link that looks fine
 * until the first send fails.
 */

import { defineHook, serviceCtl, streamRestore } from '@celilo/capabilities';

const SIGNAL_DATA_DIR = '/var/lib/signal-cli';

export default defineHook({
  hook: 'on_restore',
  requires: [] as const,
  handler: async ({ systems, logger, inputs }) => {
    const target = systems[0];
    if (!target) throw new Error('No deployed system found for signal');

    const restoreDir = (inputs as { restore_dir: string }).restore_dir;

    logger.info('Stopping signal-cli before restoring its data directory');
    serviceCtl(target, 'signal-cli', 'stop');

    const result = streamRestore(
      target,
      `${restoreDir}/signal-cli-data.tar.gz`,
      `tar -xzf - -C ${SIGNAL_DATA_DIR}`,
    );
    if (!result.ok) {
      throw new Error(`Failed to restore signal-cli data: ${result.stderr || result.stdout}`);
    }

    serviceCtl(target, 'signal-cli', 'start');
    logger.info('signal-cli restarted with the restored link');

    return { restored_items: 1 };
  },
});
