/**
 * Signal on_uninstall.
 *
 * Note what is NOT done here: the device is not unlinked from the Signal
 * account. Unlinking is destructive and irreversible from celilo's side, and
 * an operator removing the module to redeploy it would lose the link and have
 * to re-scan. The stale linked device is visible and removable from the phone.
 */

import { defineHook } from '@celilo/capabilities';

export default defineHook({
  hook: 'on_uninstall',
  requires: [] as const,
  handler: async ({ logger }) => {
    logger.info('signal-cli service will be removed with its host.');
    logger.info('The linked device remains on your Signal account — remove it from');
    logger.info('Settings → Linked Devices if this transport is gone for good.');
  },
});
