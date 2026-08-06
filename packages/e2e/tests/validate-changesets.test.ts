import { describe, expect, test } from 'bun:test';
import {
  invalidChangesetPackages,
  parseChangesetPackages,
} from '../../../scripts/validate-changesets';

describe('parseChangesetPackages', () => {
  test('extracts bumped package names from frontmatter', () => {
    const md = ['---', '"@celilo/cli": patch', '"@celilo/core": minor', '---', '', 'desc'].join(
      '\n',
    );
    expect(parseChangesetPackages(md)).toEqual(['@celilo/cli', '@celilo/core']);
  });

  test('empty changeset (no frontmatter entries) → []', () => {
    expect(parseChangesetPackages('---\n---\n\nchore: docs only')).toEqual([]);
  });

  test('tolerates single quotes and stops at the closing fence', () => {
    const md = ['---', "'@celilo/e2e': major", '---', "'@celilo/not-a-pkg': patch"].join('\n');
    // The line after the closing fence is body text, not a bump.
    expect(parseChangesetPackages(md)).toEqual(['@celilo/e2e']);
  });

  test('ignores non-bump lines and malformed entries', () => {
    const md = ['---', '"@celilo/cli": banana', 'random: patch', '---'].join('\n');
    expect(parseChangesetPackages(md)).toEqual([]);
  });
});

describe('invalidChangesetPackages', () => {
  const publishable = new Set(['@celilo/cli', '@celilo/core', '@celilo/e2e']);

  test('all-publishable → no errors', () => {
    expect(invalidChangesetPackages(['@celilo/cli', '@celilo/core'], publishable)).toEqual([]);
  });

  test('flags a private/nonexistent/misspelled package', () => {
    expect(
      invalidChangesetPackages(
        ['@celilo/cli', '@celilo/registry-server', '@celilo/cor'],
        publishable,
      ),
    ).toEqual(['@celilo/registry-server', '@celilo/cor']);
  });

  test('empty named list → no errors (empty changeset is valid)', () => {
    expect(invalidChangesetPackages([], publishable)).toEqual([]);
  });
});

describe('@celilo/e2e is releasable like any other workspace package', () => {
  // It was ignore-listed because the tarball 413'd on npm (ISS-0047 / ce-i97).
  // That size problem was fixed but the restriction was never lifted, so every
  // e2e change needed a hand-bumped version — and hand-bumps drift: the repo
  // sat at 0.10.1 while npm's latest was 0.10.0, with no red check anywhere,
  // because npm-consumer-smoke installs from locally-packed tarballs.
  test('naming it in a changeset is valid', () => {
    const publishable = new Set(['@celilo/cli', '@celilo/e2e']);
    expect(invalidChangesetPackages(['@celilo/e2e'], publishable)).toEqual([]);
  });
});
