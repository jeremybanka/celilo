/**
 * Normal-mode publish integration test.
 *
 * Sets up a two-package synthetic workspace (leaf + consumer with
 * `workspace:^` on the leaf), publishes both to verdaccio in dep
 * order, and asserts:
 *
 *   1. Both versions land at @latest.
 *   2. The consumer's `workspace:^` got rewritten to `^X.Y.Z`
 *      pointing at the just-published leaf version.
 *   3. The leaf's published version === its source package.json
 *      version (no rewrite for self).
 *
 * Catches the bug class that motivated this whole test surface:
 * @celilo/cli@0.3.0/0.3.1/0.3.2 publishing with `event-bus: ^0.1.0`
 * regardless of event-bus's actual version. The harness ensures
 * verifyPublishedDeps would have caught it.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { skipIntegration } from '../../src/test-utils/integration-guard';
import { type PublishHarness, setupHarness, writeFixturePackage } from './harness';

describe.skipIf(skipIntegration({ tools: ['npm'] }))('publish — normal mode', () => {
  let harness: PublishHarness;

  beforeEach(async () => {
    harness = await setupHarness();
  });

  afterEach(async () => {
    await harness.dispose();
  });

  test('publishes leaf + consumer; consumer pins to ^leafVersion', async () => {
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

    const versions = new Map<string, string>([
      ['@celilo-test/leaf', '0.1.0'],
      ['@celilo-test/consumer', '0.2.0'],
    ]);

    // Leaf first (dependency order).
    const leafResult = await harness.publishPackage('packages/leaf', versions, {});
    expect(leafResult.rewrites).toEqual([]); // leaf has no workspace deps

    const consumerResult = await harness.publishPackage('packages/consumer', versions, {});
    expect(consumerResult.rewrites).toHaveLength(1);
    expect(consumerResult.rewrites[0]).toEqual({
      depName: '@celilo-test/leaf',
      bucket: 'dependencies',
      newSpec: '^0.1.0',
    });

    // Both versions are on the registry.
    expect(harness.viewVersion('@celilo-test/leaf', '0.1.0')).toBe('0.1.0');
    expect(harness.viewVersion('@celilo-test/consumer', '0.2.0')).toBe('0.2.0');

    // @latest tag points at the just-published versions.
    expect(harness.viewField('@celilo-test/leaf', 'dist-tags.latest')).toBe('0.1.0');
    expect(harness.viewField('@celilo-test/consumer', 'dist-tags.latest')).toBe('0.2.0');

    // The consumer's published dep is the rewritten caret pin, NOT
    // workspace:^. This is the bug class verifyPublishedDeps was
    // built to catch.
    expect(harness.viewField('@celilo-test/consumer@0.2.0', 'dependencies.@celilo-test/leaf')).toBe(
      '^0.1.0',
    );

    // Source package.json is restored to workspace:^ after publish.
    const consumerOnDisk = harness.readPkg('packages/consumer');
    expect(consumerOnDisk.dependencies?.['@celilo-test/leaf']).toBe('workspace:^');
  });

  test('workspace:~ becomes ~X.Y.Z; workspace:* stays as *', async () => {
    writeFixturePackage(harness.workspaceRoot, 'packages/leaf', {
      name: '@celilo-test/leaf',
      version: '0.1.0',
    });
    writeFixturePackage(harness.workspaceRoot, 'packages/consumer', {
      name: '@celilo-test/consumer',
      version: '0.2.0',
      dependencies: {
        '@celilo-test/leaf': 'workspace:~',
      },
      devDependencies: {
        '@celilo-test/leaf': 'workspace:*',
      },
    });

    const versions = new Map<string, string>([
      ['@celilo-test/leaf', '0.1.0'],
      ['@celilo-test/consumer', '0.2.0'],
    ]);

    await harness.publishPackage('packages/leaf', versions, {});
    await harness.publishPackage('packages/consumer', versions, {});

    expect(harness.viewField('@celilo-test/consumer@0.2.0', 'dependencies.@celilo-test/leaf')).toBe(
      '~0.1.0',
    );
    expect(
      harness.viewField('@celilo-test/consumer@0.2.0', 'devDependencies.@celilo-test/leaf'),
    ).toBe('*');
  });
});
