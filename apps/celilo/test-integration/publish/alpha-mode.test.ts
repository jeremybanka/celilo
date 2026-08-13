/**
 * Alpha-mode publish integration test.
 *
 * Exercises the --alpha dist-tag flow end-to-end against verdaccio:
 *
 *   1. Published version is `X.Y.Z-alpha.N` (not `X.Y.Z`).
 *   2. The `@alpha` dist-tag points at the new version.
 *   3. The `@latest` dist-tag is NOT updated (consumers running
 *      `bun add <pkg>` continue to get the prior real version, if
 *      any).
 *   4. Workspace deps in the published consumer use exact pins to
 *      the alpha — `^0.1.0-alpha.0` semver caret semantics exclude
 *      most alphas, so the executor pins to the bare version.
 *   5. `gitHead` is stamped onto the published package.json so the
 *      next --alpha run can auto-skip if source is unchanged.
 *
 * Companion to alpha.test.ts (pure helpers) and workspace.test.ts
 * (planner); this is the end-to-end proof the policy lands on a
 * real registry.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { skipIntegration } from '../../src/test-utils/integration-guard';
import { type PublishHarness, setupHarness, writeFixturePackage } from './harness';

describe.skipIf(skipIntegration({ tools: ['npm'] }))('publish — alpha mode', () => {
  let harness: PublishHarness;

  beforeEach(async () => {
    harness = await setupHarness();
  });

  afterEach(async () => {
    await harness.dispose();
  });

  test('publishes X.Y.Z-alpha.0 under @alpha dist-tag', async () => {
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.1.0',
    });

    // Alpha mode versions map points sibling references at their
    // alpha versions (handled by the planner in real code; this test
    // simulates the planner's output).
    const versions = new Map<string, string>([['@celilo-test/leaf', '0.1.0-alpha.0']]);

    await harness.publishPackage('packages/leaf', versions, {
      targetVersion: '0.1.0-alpha.0',
      exactPins: true,
      gitHead: 'abcdef1234567890',
      tag: 'alpha',
    });

    // The alpha version is on the registry.
    expect(harness.viewVersion('@celilo-test/leaf', '0.1.0-alpha.0')).toBe('0.1.0-alpha.0');

    // @alpha dist-tag points at it.
    expect(harness.viewField('@celilo-test/leaf', 'dist-tags.alpha')).toBe('0.1.0-alpha.0');

    // @latest is NOT set to the alpha — verdaccio sets @latest to
    // the first publish since there's no prior real version, but
    // crucially the alpha publish didn't OVERRIDE @latest with the
    // alpha if a real version was already there. We test that next.
  });

  test('alpha publish does not move @latest off the prior real version', async () => {
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.1.0',
    });

    // First publish a real version.
    await harness.publishPackage('packages/leaf', new Map([['@celilo-test/leaf', '0.1.0']]), {});
    expect(harness.viewField('@celilo-test/leaf', 'dist-tags.latest')).toBe('0.1.0');

    // Now bump source + publish an alpha of the next version.
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.2.0',
    });
    await harness.publishPackage(
      'packages/leaf',
      new Map([['@celilo-test/leaf', '0.2.0-alpha.0']]),
      {
        targetVersion: '0.2.0-alpha.0',
        exactPins: true,
        gitHead: 'fakehead00000000',
        tag: 'alpha',
      },
    );

    // @alpha moves; @latest stays.
    expect(harness.viewField('@celilo-test/leaf', 'dist-tags.alpha')).toBe('0.2.0-alpha.0');
    expect(harness.viewField('@celilo-test/leaf', 'dist-tags.latest')).toBe('0.1.0');
  });

  test('consumer-of-alpha pins to exact alpha version (no caret)', async () => {
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.1.0',
    });
    writeFixturePackage(harness.workspaceRoot, 'packages/consumer', {
      name: '@celilo-test/consumer',
      version: '0.2.0',
      dependencies: {
        '@celilo-test/leaf': 'workspace:^',
      },
    });

    // Versions map: in alpha mode, the planner tightens sibling
    // references to alpha versions.
    const alphaVersions = new Map([
      ['@celilo-test/leaf', '0.1.0-alpha.0'],
      ['@celilo-test/consumer', '0.2.0-alpha.0'],
    ]);

    await harness.publishPackage('packages/leaf', alphaVersions, {
      targetVersion: '0.1.0-alpha.0',
      exactPins: true,
      gitHead: 'fakehead00000000',
      tag: 'alpha',
    });
    const consumerResult = await harness.publishPackage('packages/consumer', alphaVersions, {
      targetVersion: '0.2.0-alpha.0',
      exactPins: true,
      gitHead: 'fakehead00000000',
      tag: 'alpha',
    });

    // The rewrite emitted an EXACT pin (no caret), because exactPins
    // is required for pre-release semver to resolve correctly.
    expect(consumerResult.rewrites[0].newSpec).toBe('0.1.0-alpha.0');

    // Verify on the registry too.
    expect(
      harness.viewField('@celilo-test/consumer@0.2.0-alpha.0', 'dependencies.@celilo-test/leaf'),
    ).toBe('0.1.0-alpha.0');
  });

  test('gitHead is stamped on the published package.json', async () => {
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.1.0',
    });

    await harness.publishPackage(
      'packages/leaf',
      new Map([['@celilo-test/leaf', '0.1.0-alpha.0']]),
      {
        targetVersion: '0.1.0-alpha.0',
        exactPins: true,
        gitHead: 'deadbeef1234567890aaaa',
        tag: 'alpha',
      },
    );

    // The published metadata has our gitHead — that's what enables
    // the auto-skip ("no source changes since prior alpha") for the
    // next --alpha run.
    expect(harness.viewField('@celilo-test/leaf@0.1.0-alpha.0', 'gitHead')).toBe(
      'deadbeef1234567890aaaa',
    );
  });

  test('source package.json is restored after alpha publish (workspace:^ stays in git)', async () => {
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.1.0',
    });
    writeFixturePackage(harness.workspaceRoot, 'packages/consumer', {
      name: '@celilo-test/consumer',
      version: '0.2.0',
      dependencies: { '@celilo-test/leaf': 'workspace:^' },
    });

    await harness.publishPackage(
      'packages/leaf',
      new Map([['@celilo-test/leaf', '0.1.0-alpha.0']]),
      {
        targetVersion: '0.1.0-alpha.0',
        exactPins: true,
        gitHead: 'fakehead00000000',
        tag: 'alpha',
      },
    );

    await harness.publishPackage(
      'packages/consumer',
      new Map([
        ['@celilo-test/leaf', '0.1.0-alpha.0'],
        ['@celilo-test/consumer', '0.2.0-alpha.0'],
      ]),
      {
        targetVersion: '0.2.0-alpha.0',
        exactPins: true,
        gitHead: 'fakehead00000000',
        tag: 'alpha',
      },
    );

    // On-disk state is back to base versions + workspace:^.
    const leafOnDisk = harness.readPkg('packages/leaf');
    expect(leafOnDisk.version).toBe('0.1.0');

    const consumerOnDisk = harness.readPkg('packages/consumer');
    expect(consumerOnDisk.version).toBe('0.2.0');
    expect(consumerOnDisk.dependencies?.['@celilo-test/leaf']).toBe('workspace:^');
  });
});
