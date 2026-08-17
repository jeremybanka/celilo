import { describe, expect, test } from 'bun:test';
import { buildRunnerTokenRequest, describeRunnerScope } from './source-forge';

/**
 * These rules are the guard against celilo#627's failure mode: a runner
 * registered at the wrong scope deploys clean, reports healthy, and then never
 * claims the jobs it was meant to. Nothing errors — the run just sits in
 * `waiting` forever. So the relationships between scope/owner/repo are checked
 * here, at config time, where a mistake can still be loud.
 */
describe('buildRunnerTokenRequest', () => {
  test('org scope carries its owner through', () => {
    expect(
      buildRunnerTokenRequest({ scope: 'org', owner: 'celilo', runnerName: 'runner-1' }),
    ).toEqual({
      scope: 'org',
      owner: 'celilo',
      runnerName: 'runner-1',
    });
  });

  test('user scope carries its owner through', () => {
    expect(
      buildRunnerTokenRequest({ scope: 'user', owner: 'forgejo-admin', runnerName: 'runner-1' }),
    ).toEqual({
      scope: 'user',
      owner: 'forgejo-admin',
      runnerName: 'runner-1',
    });
  });

  test('repo scope carries owner and repo', () => {
    expect(
      buildRunnerTokenRequest({
        scope: 'repo',
        owner: 'forgejo-admin',
        repo: 'homepage',
        runnerName: 'runner-1',
      }),
    ).toEqual({ scope: 'repo', owner: 'forgejo-admin', repo: 'homepage', runnerName: 'runner-1' });
  });

  test('instance scope drops owner/repo entirely', () => {
    expect(buildRunnerTokenRequest({ scope: 'instance', runnerName: 'runner-1' })).toEqual({
      scope: 'instance',
      runnerName: 'runner-1',
    });
  });

  // The manifest gives runner_owner a default and runner_repo an empty default,
  // so every scope receives all three fields. Empty strings must read as
  // "absent", not as an owner literally named "".
  test('empty-string owner/repo are treated as absent, not as values', () => {
    expect(
      buildRunnerTokenRequest({ scope: 'instance', owner: '', repo: '', runnerName: 'runner-1' }),
    ).toEqual({
      scope: 'instance',
      runnerName: 'runner-1',
    });
    expect(
      buildRunnerTokenRequest({
        scope: 'org',
        owner: 'celilo',
        repo: '  ',
        runnerName: 'runner-1',
      }),
    ).toEqual({
      scope: 'org',
      owner: 'celilo',
      runnerName: 'runner-1',
    });
  });

  test('rejects an unknown scope rather than falling back to org', () => {
    expect(() =>
      buildRunnerTokenRequest({ scope: 'organisation', owner: 'celilo', runnerName: 'runner-1' }),
    ).toThrow(/runner_scope must be one of/);
  });

  // The dangerous direction: a caller who thinks they scoped to an owner must
  // never quietly get the entire forge instead.
  test('instance scope with an owner throws and names the fix', () => {
    expect(() =>
      buildRunnerTokenRequest({ scope: 'instance', owner: 'celilo', runnerName: 'runner-1' }),
    ).toThrow(/takes no runner_owner/);
  });

  test('instance scope with a repo throws', () => {
    expect(() =>
      buildRunnerTokenRequest({ scope: 'instance', repo: 'homepage', runnerName: 'runner-1' }),
    ).toThrow(/takes no runner_repo/);
  });

  test.each(['org', 'user', 'repo'])('%s scope requires an owner', (scope: string) => {
    expect(() => buildRunnerTokenRequest({ scope, runnerName: 'runner-1' })).toThrow(
      /requires runner_owner/,
    );
  });

  test('repo scope requires a repo', () => {
    expect(() =>
      buildRunnerTokenRequest({ scope: 'repo', owner: 'celilo', runnerName: 'runner-1' }),
    ).toThrow(/requires runner_repo/);
  });

  // A repo passed to org/user scope means the operator wanted repo scope; using
  // it would register far wider than they asked, ignoring it far narrower.
  test.each(['org', 'user'])('%s scope rejects a stray repo', (scope: string) => {
    expect(() =>
      buildRunnerTokenRequest({ scope, owner: 'celilo', repo: 'celilo', runnerName: 'runner-1' }),
    ).toThrow(/takes no runner_repo/);
  });
});

describe('describeRunnerScope', () => {
  test('spells out what each scope actually covers', () => {
    expect(describeRunnerScope({ scope: 'instance', runnerName: 'runner-1' })).toContain(
      'whole forge',
    );
    expect(
      describeRunnerScope({ scope: 'user', owner: 'forgejo-admin', runnerName: 'runner-1' }),
    ).toContain("user 'forgejo-admin'");
    expect(
      describeRunnerScope({ scope: 'org', owner: 'celilo', runnerName: 'runner-1' }),
    ).toContain("org 'celilo'");
    expect(
      describeRunnerScope({
        scope: 'repo',
        owner: 'forgejo-admin',
        repo: 'homepage',
        runnerName: 'runner-1',
      }),
    ).toContain("'forgejo-admin/homepage'");
  });

  test('an omitted scope reads as org, matching the request default', () => {
    expect(describeRunnerScope({ owner: 'celilo', runnerName: 'runner-1' })).toContain(
      "org 'celilo'",
    );
  });
});
