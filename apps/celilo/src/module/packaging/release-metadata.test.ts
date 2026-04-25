import { describe, expect, test } from 'bun:test';
import { type GitCommandRunner, buildReleaseMetadata, collectGitInfo } from './release-metadata';

describe('buildReleaseMetadata', () => {
  test('produces a stable shape from injected inputs', () => {
    const meta = buildReleaseMetadata({
      moduleId: 'caddy',
      version: '1.2.0+3',
      git: { sha: 'abc1234', branch: 'main', dirty: false },
      cliVersion: '0.1.5',
      message: 'Fix DNS race',
      publishedAt: new Date('2026-04-25T18:30:00Z'),
    });

    expect(meta).toEqual({
      module_id: 'caddy',
      version: '1.2.0+3',
      git_sha: 'abc1234',
      git_branch: 'main',
      git_dirty: false,
      published_at: '2026-04-25T18:30:00.000Z',
      published_by_cli_version: '0.1.5',
      message: 'Fix DNS race',
    });
  });

  test('null message is preserved (no defaulting to empty string)', () => {
    const meta = buildReleaseMetadata({
      moduleId: 'x',
      version: '1.0.0+1',
      git: { sha: null, branch: null, dirty: false },
      cliVersion: '0.1.5',
      message: null,
      publishedAt: new Date('2026-04-25T00:00:00Z'),
    });
    expect(meta.message).toBeNull();
  });

  test('defaults publishedAt to now when omitted', () => {
    const before = Date.now();
    const meta = buildReleaseMetadata({
      moduleId: 'x',
      version: '1.0.0+1',
      git: { sha: null, branch: null, dirty: false },
      cliVersion: '0.1.5',
      message: null,
    });
    const stamped = new Date(meta.published_at).getTime();
    expect(stamped).toBeGreaterThanOrEqual(before);
    expect(stamped).toBeLessThanOrEqual(Date.now());
  });
});

describe('collectGitInfo', () => {
  test('returns nulls + clean when not in a git checkout', () => {
    const run: GitCommandRunner = () => null;
    expect(collectGitInfo('/tmp/x', run)).toEqual({
      sha: null,
      branch: null,
      dirty: false,
    });
  });

  test('reads sha + branch + clean status', () => {
    const calls: string[][] = [];
    const run: GitCommandRunner = (args) => {
      calls.push(args);
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return 'abc1234';
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'main';
      if (args[0] === 'status') return '';
      return null;
    };

    const info = collectGitInfo('/tmp/x', run);

    expect(info).toEqual({ sha: 'abc1234', branch: 'main', dirty: false });
    expect(calls).toEqual([
      ['rev-parse', 'HEAD'],
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      ['status', '--porcelain'],
    ]);
  });

  test('detached HEAD reports null branch', () => {
    const run: GitCommandRunner = (args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return 'abc1234';
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'HEAD';
      if (args[0] === 'status') return '';
      return null;
    };
    expect(collectGitInfo('/tmp/x', run).branch).toBeNull();
  });

  test('non-empty status output → dirty=true', () => {
    const run: GitCommandRunner = (args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return 'abc1234';
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'main';
      if (args[0] === 'status') return ' M src/foo.ts\n?? new-file.txt';
      return null;
    };
    expect(collectGitInfo('/tmp/x', run).dirty).toBe(true);
  });
});
