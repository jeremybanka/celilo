import { describe, expect, test } from 'bun:test';
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkGitHygiene, checkModuleStale } from './git-hygiene';

interface TempRepo {
  dir: string;
  cleanup: () => void;
  exec: (cmd: string) => string;
}

/**
 * Spin up a fresh git repo in a temp dir. Returns helpers for committing
 * files and a cleanup function. Tests use this to construct exact git
 * histories without polluting the surrounding working tree.
 */
function makeTempRepo(): TempRepo {
  const dir = mkdtempSync(join(tmpdir(), 'celilo-git-hygiene-'));
  const exec = (cmd: string): string =>
    execSync(cmd, { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
  exec('git init -q');
  exec('git config user.email "test@example.com"');
  exec('git config user.name "Test"');
  exec('git config commit.gpgsign false');
  return {
    dir,
    exec,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe('checkModuleStale', () => {
  test('null when manifest.yml is the most recently committed file', () => {
    const repo = makeTempRepo();
    try {
      writeFileSync(join(repo.dir, 'install.sh'), '#!/bin/sh\n');
      repo.exec('git add install.sh && git commit -q -m "initial src"');
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.0\n');
      repo.exec('git add manifest.yml && git commit -q -m "manifest"');

      expect(checkModuleStale(repo.dir)).toBeNull();
    } finally {
      repo.cleanup();
    }
  });

  test('returns issue when src has commits past last manifest commit', () => {
    const repo = makeTempRepo();
    try {
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.0\n');
      repo.exec('git add manifest.yml && git commit -q -m "manifest"');
      writeFileSync(join(repo.dir, 'install.sh'), '#!/bin/sh\necho hi\n');
      repo.exec('git add install.sh && git commit -q -m "src change"');

      const issue = checkModuleStale(repo.dir);
      expect(issue).not.toBeNull();
      expect(issue?.lastSrcCommit).toMatch(/^[0-9a-f]{40}$/);
      expect(issue?.lastManifestCommit).toMatch(/^[0-9a-f]{40}$/);
      expect(issue?.lastSrcCommit).not.toBe(issue?.lastManifestCommit);
    } finally {
      repo.cleanup();
    }
  });

  test('null when same commit touched both src and manifest', () => {
    const repo = makeTempRepo();
    try {
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.0\n');
      writeFileSync(join(repo.dir, 'install.sh'), '#!/bin/sh\n');
      repo.exec('git add . && git commit -q -m "both"');

      expect(checkModuleStale(repo.dir)).toBeNull();
    } finally {
      repo.cleanup();
    }
  });

  test('null when not in a git repo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'celilo-git-hygiene-bare-'));
    try {
      writeFileSync(join(dir, 'manifest.yml'), 'id: x\n');
      expect(checkModuleStale(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('checkGitHygiene', () => {
  test('all ok on a fresh, clean repo with manifest as latest commit', () => {
    const repo = makeTempRepo();
    try {
      writeFileSync(join(repo.dir, 'install.sh'), '#!/bin/sh\n');
      repo.exec('git add . && git commit -q -m "src"');
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.0\n');
      repo.exec('git add . && git commit -q -m "manifest"');

      const checks = checkGitHygiene(repo.dir);
      expect(checks.every((c) => c.status === 'ok')).toBe(true);
    } finally {
      repo.cleanup();
    }
  });

  test('fail on stale-version drift, with the same actionable message publish uses', () => {
    const repo = makeTempRepo();
    try {
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.0\n');
      repo.exec('git add . && git commit -q -m "manifest"');
      writeFileSync(join(repo.dir, 'install.sh'), '#!/bin/sh\n');
      repo.exec('git add . && git commit -q -m "src after manifest"');

      const checks = checkGitHygiene(repo.dir);
      const stale = checks.find((c) => c.name === 'stale-version drift');
      expect(stale?.status).toBe('fail');
      expect(stale?.message).toContain('manifest.yml');
      expect(stale?.message).toContain('+N');
    } finally {
      repo.cleanup();
    }
  });

  test('skips the stale gate for version_source: changeset (apps order by +N)', () => {
    const repo = makeTempRepo();
    try {
      // Same stale shape that fails above — src committed after manifest.
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.0\n');
      repo.exec('git add . && git commit -q -m "manifest"');
      writeFileSync(join(repo.dir, 'install.sh'), '#!/bin/sh\n');
      repo.exec('git add . && git commit -q -m "src after manifest"');

      const stale = checkGitHygiene(repo.dir, 'changeset').find(
        (c) => c.name === 'stale-version drift',
      );
      expect(stale?.status).toBe('ok'); // gate N/A, not a fail
      expect(stale?.message).toContain('changeset');
    } finally {
      repo.cleanup();
    }
  });

  test('skips the stale gate for version_source: pin', () => {
    const repo = makeTempRepo();
    try {
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.0\n');
      repo.exec('git add . && git commit -q -m "manifest"');
      writeFileSync(join(repo.dir, 'install.sh'), '#!/bin/sh\n');
      repo.exec('git add . && git commit -q -m "src after manifest"');

      const stale = checkGitHygiene(repo.dir, 'pin').find((c) => c.name === 'stale-version drift');
      expect(stale?.status).toBe('ok');
      expect(stale?.message).toContain('pin');
    } finally {
      repo.cleanup();
    }
  });

  test('warn on dirty working tree', () => {
    const repo = makeTempRepo();
    try {
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.0\n');
      repo.exec('git add . && git commit -q -m "manifest"');
      // Edit something without committing — dirty tree.
      writeFileSync(join(repo.dir, 'manifest.yml'), 'id: x\nversion: 1.0.1\n');

      const checks = checkGitHygiene(repo.dir);
      const tree = checks.find((c) => c.name === 'working tree');
      expect(tree?.status).toBe('warn');
      expect(tree?.message).toContain('uncommitted');
    } finally {
      repo.cleanup();
    }
  });
});
