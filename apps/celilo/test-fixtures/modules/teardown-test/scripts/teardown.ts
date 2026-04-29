/**
 * Teardown hook for the `teardown-test` fixture module.
 *
 * Side-effects: writes a marker file at the path given by
 * TEARDOWN_TEST_MARKER (env var the test sets before running
 * `module remove`). The test asserts the file exists, proving
 * that `module remove` actually invoked the on_uninstall hook.
 *
 * If TEARDOWN_TEST_MARKER is unset, the hook still succeeds — it
 * just doesn't write anything. Keeps the fixture importable in
 * scenarios that don't care about the side-effect.
 */
import { writeFileSync } from 'node:fs';
import { defineHook } from '@celilo/capabilities';

export default defineHook({
  hook: 'on_uninstall',
  requires: [],
  optional: [],
  handler: async ({ logger }) => {
    const markerPath = process.env.TEARDOWN_TEST_MARKER;
    if (markerPath) {
      writeFileSync(markerPath, `teardown ran at ${new Date().toISOString()}\n`);
      logger.info(`Wrote marker: ${markerPath}`);
    } else {
      logger.info('No TEARDOWN_TEST_MARKER env var set; nothing to write');
    }
  },
});
