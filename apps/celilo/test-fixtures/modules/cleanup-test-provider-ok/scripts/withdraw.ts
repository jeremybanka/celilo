/**
 * A withdrawal that succeeds, and LEAVES A TRACE.
 *
 * The trace is the point. A hook that merely returns cannot distinguish "ran"
 * from "was never dispatched", and the gate's job is to prove this provider was
 * still told after another one threw (design D13).
 *
 * It appends to a file named by the environment rather than writing module
 * config, deliberately: persisting config means shelling out to the `celilo`
 * binary, which is a PATH dependency the test harness does not guarantee — a
 * missing binary would read as "the hook never ran", which is precisely the
 * thing this fixture exists to distinguish.
 */

import { appendFileSync } from 'node:fs';
import { defineHook } from '@celilo/capabilities';

export default defineHook<Record<string, unknown>, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const marker = process.env.CLEANUP_TEST_MARKER;
    if (!marker) {
      throw new Error('CLEANUP_TEST_MARKER is unset — the fixture cannot record that it ran');
    }
    appendFileSync(marker, `${String(ctx.consumer)}\n`);
  },
});
