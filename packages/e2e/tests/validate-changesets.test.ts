import { describe, expect, test } from 'bun:test';
import {
  changesetIgnoreList,
  invalidChangesetPackages,
  missingIgnoredPackages,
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
    const md = ["---", "'@celilo/e2e': major", '---', "'@celilo/not-a-pkg': patch"].join('\n');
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
      invalidChangesetPackages(['@celilo/cli', '@celilo/registry-server', '@celilo/cor'], publishable),
    ).toEqual(['@celilo/registry-server', '@celilo/cor']);
  });

  test('empty named list → no errors (empty changeset is valid)', () => {
    expect(invalidChangesetPackages([], publishable)).toEqual([]);
  });
});

describe('changesetIgnoreList', () => {
  test('reads a populated ignore array', () => {
    expect(changesetIgnoreList({ ignore: ['@celilo/e2e'] })).toEqual(['@celilo/e2e']);
  });

  test('empty / missing / non-object → []', () => {
    expect(changesetIgnoreList({ ignore: [] })).toEqual([]);
    expect(changesetIgnoreList({})).toEqual([]);
    expect(changesetIgnoreList(null)).toEqual([]);
  });
});

describe('missingIgnoredPackages (ce-i97 recurrence gate)', () => {
  test('e2e ignore-listed → nothing missing', () => {
    expect(missingIgnoredPackages(['@celilo/e2e'], ['@celilo/e2e'])).toEqual([]);
  });

  test('empty ignore list → e2e flagged (the exact ce-i97 bug)', () => {
    expect(missingIgnoredPackages([], ['@celilo/e2e'])).toEqual(['@celilo/e2e']);
  });
});
