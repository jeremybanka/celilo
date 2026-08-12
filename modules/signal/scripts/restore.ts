/**
 * Signal on_restore — put the device identity back.
 *
 * The daemon is stopped first: signal-cli holds its account database open, and
 * restoring underneath a running process yields a corrupt link that looks fine
 * until the first send fails.
 *
 * ⚠️ Carried the same defect as the backup hook — reading `inputs.restore_dir`
 * from an `inputs` property that does not exist (#619). Worse in consequence
 * there than here: a restore that throws on its first statement is discovered
 * on the day the device identity is already gone. Inputs live directly on the
 * context.
 *
 * The work lives in `restoreSignalData` behind injected deps so it can be
 * tested without SSH; the hook is the thin adapter that reads the context.
 */

import {
  type RemoteTarget,
  type Runner,
  defineHook,
  execRunner,
  serviceCtl,
  streamRestore,
} from '@celilo/capabilities';
import type { SignalConfig } from '../celilo/types';

const SIGNAL_DATA_DIR = '/var/lib/signal-cli';

export interface RestoreDeps {
  target: RemoteTarget;
  restoreDir: string;
  logger: { info: (msg: string) => void };
  run?: Runner;
}

export function restoreSignalData(deps: RestoreDeps) {
  const { target, restoreDir, logger, run = execRunner } = deps;

  logger.info('Stopping signal-cli before restoring its data directory');
  serviceCtl(target, 'signal-cli', 'stop', run);

  const result = streamRestore(
    target,
    `${restoreDir}/signal-cli-data.tar.gz`,
    `tar -xzf - -C ${SIGNAL_DATA_DIR}`,
    run,
  );
  if (!result.ok) {
    // Restart before surfacing the failure: leaving the daemon stopped turns a
    // failed restore into an outage on top of a failed restore.
    serviceCtl(target, 'signal-cli', 'start', run);
    throw new Error(`Failed to restore signal-cli data: ${result.stderr || result.stdout}`);
  }

  serviceCtl(target, 'signal-cli', 'start', run);
  logger.info('signal-cli restarted with the restored link');

  return { restored_items: 1 };
}

export default defineHook<SignalConfig, [], [], 'on_restore'>({
  hook: 'on_restore',
  requires: [],
  handler: async (ctx) => {
    const target = ctx.systems[0];
    if (!target) throw new Error('No deployed system found for signal');

    const restoreDir = ctx.restore_dir as string;
    if (!restoreDir) throw new Error('No restore_dir provided');

    return restoreSignalData({ target, restoreDir, logger: ctx.logger });
  },
});
