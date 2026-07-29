/**
 * Signal on_install.
 *
 * Deliberately does NOT attempt to link the device. Linking requires scanning
 * a QR code with the primary phone — a human action that cannot be automated
 * and must not be silently skipped. The hook instead reports the exact command
 * to run, so the operator learns what remains at install time rather than when
 * the first page fails to arrive.
 */

import { defineHook } from '@celilo/capabilities';
import type { SignalConfig } from '../celilo/types';

export default defineHook({
  hook: 'on_install',
  requires: [] as const,
  handler: async ({ config, logger, systems }) => {
    const typed = config as SignalConfig;
    // From `systems`, not config: the address is infrastructure-derived and is
    // not present in a hook's config view.
    const host = systems[0]?.ipv4_address ?? 'the signal host';
    logger.info(`signal-cli daemon configured on ${host}:${typed.rpc_port}`);
    logger.info('');
    logger.info('ONE MANUAL STEP REMAINS — link this device to your Signal account.');
    // Deliberately an instruction for the operator, not something celilo runs:
    // linking prints a QR that a human has to scan with their phone, so it
    // cannot be automated and there is nothing here for a remote-ops primitive
    // to do. Phrased as "on <host>, run X" rather than as a shell command so it
    // reads as guidance and does not trip the no-hand-built-SSH gate.
    logger.info(`  On ${host}, run:  signal-cli link -n celilo`);
    logger.info('  then scan the printed QR with Signal on your phone:');
    logger.info('  Settings → Linked Devices → Link New Device');
    logger.info('');
    logger.info('Until then `celilo monitor run signal` will report account_linked failing.');
  },
});
