import { describe, expect, test } from 'bun:test';
import { assertDeliverable, selectDeliveryVersion, topChangelogVersion } from './delivery-version';

/** npm holding exactly these versions of @celilo/cli. */
function npmHas(...versions: string[]) {
  return (_name: string, version: string) => versions.includes(version);
}

describe('selectDeliveryVersion', () => {
  // celilo#681, release run 2360: one run both versioned and published.
  // `changeset version` bumped the tree to 0.22.0, the publish step (which runs
  // AFTER it) shipped 0.22.0 to npm, and the delivery steps used the pre-bump
  // pin — .deb 1:0.21.0, tag v0.21.0, fleet one release behind. Green throughout.
  test('delivers what the run published when it both versioned and published', () => {
    expect(selectDeliveryVersion('0.21.0', '0.22.0', true)).toBe('0.22.0');
  });

  // The other direction, and the reason the pre-mutation pin exists at all: a
  // run that opens the version PR but publishes nothing has a tree bumped to a
  // version living only on changeset-release/main. Delivering it built a .deb
  // for 0.16.2 while npm had 0.16.1; the postinst could not resolve it.
  test('does NOT deliver a bumped-but-unpublished version', () => {
    expect(selectDeliveryVersion('0.16.1', '0.16.2', false)).toBe('0.16.1');
  });

  test('publish-only run delivers the version it published', () => {
    expect(selectDeliveryVersion('0.22.0', '0.22.0', true)).toBe('0.22.0');
  });

  test('module-only run delivers main, unchanged', () => {
    expect(selectDeliveryVersion('0.22.0', '0.22.0', false)).toBe('0.22.0');
  });
});

describe('assertDeliverable — the recurrence gate', () => {
  // Rule 7.6: pointed at the exact run-2360 shape, with the OLD pinned value.
  // npm-presence alone would NOT have caught this — 0.21.0 was genuinely on
  // npm. What is wrong is that it is not what THIS run published, which the
  // CHANGELOG (the same text the release body is generated from) proves.
  test('fails on the run-2360 shape: delivering a version this run did not publish', () => {
    expect(() =>
      assertDeliverable('0.21.0', {
        publishedThisRun: true,
        changelogVersion: '0.22.0',
        isPublished: npmHas('0.21.0', '0.22.0'),
      }),
    ).toThrow(/delivering 0\.21\.0 but this run published 0\.22\.0/);
  });

  // The 0.16.2 shape: nothing on npm to install.
  test('fails when the delivered version is not on npm', () => {
    expect(() =>
      assertDeliverable('0.16.2', {
        publishedThisRun: true,
        changelogVersion: '0.16.2',
        isPublished: npmHas('0.16.1'),
      }),
    ).toThrow(/is not on npm/);
  });

  test('passes when the delivered version is what this run published', () => {
    expect(() =>
      assertDeliverable('0.22.0', {
        publishedThisRun: true,
        changelogVersion: '0.22.0',
        isPublished: npmHas('0.22.0'),
      }),
    ).not.toThrow();
  });

  // A version-only run legitimately leaves the CHANGELOG ahead of what it
  // delivers, so the CHANGELOG check must not fire — but npm-presence still must.
  test('tolerates a CHANGELOG ahead of main when this run published nothing', () => {
    expect(() =>
      assertDeliverable('0.21.0', {
        publishedThisRun: false,
        changelogVersion: '0.22.0',
        isPublished: npmHas('0.21.0'),
      }),
    ).not.toThrow();
  });

  test('still requires npm presence on a run that published nothing', () => {
    expect(() =>
      assertDeliverable('0.21.0', {
        publishedThisRun: false,
        changelogVersion: '0.22.0',
        isPublished: npmHas('0.20.0'),
      }),
    ).toThrow(/is not on npm/);
  });
});

describe('topChangelogVersion', () => {
  test('reads the first entry, not the `# @celilo/cli` title', () => {
    expect(
      topChangelogVersion('# @celilo/cli\n\n## 0.22.0\n\n### Minor Changes\n\n## 0.21.0\n'),
    ).toBe('0.22.0');
  });

  test('handles a prerelease version', () => {
    expect(topChangelogVersion('# @celilo/cli\n\n## 0.23.0-alpha.1\n')).toBe('0.23.0-alpha.1');
  });

  test('throws rather than guessing when there is no entry', () => {
    expect(() => topChangelogVersion('# @celilo/cli\n')).toThrow(/no `## <version>` entry/);
  });
});
