// THROWAWAY — celilo#703 Rule 7.6 proof that the new PR-gate step can fail.
// Removed in the next commit on this branch.
import { expect, test } from 'bun:test';

test('canary: the integration step must be able to fail a PR', () => {
  expect('integration tests ran in CI').toBe('and this assertion is wrong on purpose');
});
