/**
 * Promote-mode publish integration test.
 *
 * Exercises the alpha → real graduation flow:
 *
 *   1. Publish `X.Y.Z-alpha.N` under @alpha (the iteration phase).
 *   2. Promote: publish `X.Y.Z` (no -alpha suffix) under @latest.
 *   3. Verify @latest moves to the base version, @alpha stays
 *      pointing at the alpha (history is preserved — operators
 *      can still pull the exact alpha if they need to).
 *   4. Workspace deps in the promoted artifact use normal caret
 *      pins (not the exact-pin form alpha mode used).
 *
 * The full publish flow in real life runs Phase 2/3/4 (consumer
 * bumps, global update, modules) after the promote — those involve
 * disk + bun-global + celilo-registry, which aren't worth simulating
 * here. We assert on the workspace-publish phase only.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { skipIntegration } from '../../src/test-utils/integration-guard';
import { type PublishHarness, setupHarness, writeFixturePackage } from './harness';

describe.skipIf(skipIntegration({ tools: ['npm'] }))('publish — promote mode', () => {
  let harness: PublishHarness;

  beforeEach(async () => {
    harness = await setupHarness();
  });

  afterEach(async () => {
    await harness.dispose();
  });

  test('promotes alpha → real, moving @latest while leaving @alpha behind', async () => {
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.1.0',
    });

    // 1. Alpha publish.
    await harness.publishPackage(
      'packages/leaf',
      new Map([['@celilo-test/leaf', '0.1.0-alpha.0']]),
      {
        targetVersion: '0.1.0-alpha.0',
        exactPins: true,
        gitHead: 'alphaheadXXXXX',
        tag: 'alpha',
      },
    );
    expect(harness.viewField('@celilo-test/leaf', 'dist-tags.alpha')).toBe('0.1.0-alpha.0');

    // 2. Promote (publish the stripped base version under @latest).
    //    The planner output for promote mode: targetVersion is the
    //    base, no tag, no exactPins, no gitHead.
    await harness.publishPackage('packages/leaf', new Map([['@celilo-test/leaf', '0.1.0']]), {
      targetVersion: '0.1.0',
    });

    // 3. @latest now points at the base; @alpha is untouched.
    expect(harness.viewField('@celilo-test/leaf', 'dist-tags.latest')).toBe('0.1.0');
    expect(harness.viewField('@celilo-test/leaf', 'dist-tags.alpha')).toBe('0.1.0-alpha.0');

    // Both versions are still available — operators can install
    // either the alpha (for reproducibility) or the real (current).
    expect(harness.viewVersion('@celilo-test/leaf', '0.1.0-alpha.0')).toBe('0.1.0-alpha.0');
    expect(harness.viewVersion('@celilo-test/leaf', '0.1.0')).toBe('0.1.0');
  });

  test('promoted consumer rewrites workspace:^ as caret (not exact)', async () => {
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.1.0',
    });
    writeFixturePackage(harness.workspaceRoot, 'packages/consumer', {
      name: '@celilo-test/consumer',
      version: '0.2.0',
      dependencies: { '@celilo-test/leaf': 'workspace:^' },
    });

    // Pre-publish the leaf at the base version so consumer's dep
    // resolves on @latest. (In real life this is automatic — the
    // promote loop publishes packages in dep order so leaf is real
    // before consumer is.)
    await harness.publishPackage('packages/leaf', new Map([['@celilo-test/leaf', '0.1.0']]), {
      targetVersion: '0.1.0',
    });

    const consumerResult = await harness.publishPackage(
      'packages/consumer',
      new Map([
        ['@celilo-test/leaf', '0.1.0'],
        ['@celilo-test/consumer', '0.2.0'],
      ]),
      {
        targetVersion: '0.2.0',
      },
    );

    // In promote mode, exactPins is OFF — we want the normal caret
    // pin so consumers pick up patch bumps of the leaf.
    expect(consumerResult.rewrites[0].newSpec).toBe('^0.1.0');
    expect(harness.viewField('@celilo-test/consumer@0.2.0', 'dependencies.@celilo-test/leaf')).toBe(
      '^0.1.0',
    );
  });
});
