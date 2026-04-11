/**
 * Test fixture: successful hook script. Migrated to defineHook in
 * HOOK_API_V2 Phase 8 — the executor now requires the brand.
 *
 * Uses `hook: 'container_created'` because that hook's contract output
 * is `SecretCapturingHookOutput` (Record<string, unknown> | void), so
 * returning an `api_key` field is allowed.
 */

import { defineHook } from '@conductor/capabilities';

export default defineHook({
  hook: 'container_created',
  requires: [],
  handler: async (ctx) => {
    ctx.logger.info('Starting test hook');
    ctx.logger.success('Test hook completed');
    return { api_key: `test-key-for-${(ctx.vps_ip as string | undefined) ?? 'unknown'}` };
  },
});
