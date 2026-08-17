/**
 * A withdrawal that always fails.
 *
 * The gate this fixture serves asserts a RECORDING, not a refusal
 * (openspec/changes/consumer-removal-cleanup, D6): the removal proceeds, this
 * provider is marked ERROR with the departing consumer named, and any other
 * provider still runs. That shape is the one most likely to pass because
 * nothing happened, so the failure has to be unconditional and loud.
 */

import { defineHook } from '@celilo/capabilities';

export default defineHook<Record<string, unknown>, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    throw new Error(`cleanup-test-provider cannot withdraw state for ${ctx.consumer}`);
  },
});
