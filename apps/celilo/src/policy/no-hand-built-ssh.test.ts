/**
 * Recurrence gate for openspec/changes/unified-management-no-ssh/proposal.md: **modules never hand-build SSH.**
 *
 * Module hooks reach a remote box through the typed primitives in
 * `@celilo/capabilities` (probe / serviceCtl / applyRenderedConfig / … — see
 * apps/celilo/MODULE_PRIMITIVES.md), never a raw `ssh root@…` string, `ssh2`, or
 * an ad-hoc `child_process` shell-out. This test scans every production module
 * script and fails if a banned pattern reappears, so the SSH-elimination work
 * can't silently erode.
 *
 * Precise on purpose: `noRestrictedImports` can't see raw ssh *strings* (the real
 * risk). We ban the SSH shapes themselves — an `ssh root@…` string catches
 * hand-built SSH however it's invoked (child_process, execSync, or the Runner),
 * and `ssh2` catches the library route. We do NOT ban `child_process` outright:
 * many modules' on_install legitimately shell LOCAL `celilo`/system commands
 * (`celilo system apply-config`), which isn't remote SSH.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Walk up from this test to the repo root (the dir holding both modules/ and apps/). */
function repoRoot(): string {
  let dir = import.meta.dir;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'modules')) && existsSync(join(dir, 'apps'))) return dir;
    dir = resolve(dir, '..');
  }
  throw new Error('could not locate repo root (no ancestor with modules/ + apps/)');
}

/** Every production `.ts` under modules/<m>/scripts/ (excludes node_modules + tests). */
function moduleScripts(): string[] {
  const modulesRoot = join(repoRoot(), 'modules');
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules') continue;
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) out.push(p);
    }
  };
  for (const mod of readdirSync(modulesRoot)) {
    const scripts = join(modulesRoot, mod, 'scripts');
    if (existsSync(scripts) && statSync(scripts).isDirectory()) walk(scripts);
  }
  return out;
}

const BANNED = [
  {
    name: 'raw ssh invocation (StrictHostKeyChecking)',
    re: /StrictHostKeyChecking/,
    hint: 'Use a remote-ops primitive (remoteExec/probe/serviceCtl/…). See MODULE_PRIMITIVES.md.',
  },
  {
    name: 'raw ssh invocation (ssh … root@)',
    re: /\bssh\s+(?:-\S+\s+|\S*root@)/,
    hint: 'Use a remote-ops primitive, not a hand-built ssh string. See MODULE_PRIMITIVES.md.',
  },
  {
    name: "'ssh2' import",
    re: /(?:from|require\()\s*['"]ssh2['"]/,
    hint: 'Modules never open their own SSH connection — use the primitives. See MODULE_PRIMITIVES.md.',
  },
];

describe('recurrence gate: modules never hand-build SSH', () => {
  const scripts = moduleScripts();

  test('scans a non-trivial set of module scripts (sanity — the scan actually ran)', () => {
    expect(scripts.length).toBeGreaterThan(10);
  });

  test('no production module script hand-builds SSH (ssh string / ssh2)', () => {
    const violations: string[] = [];
    for (const file of scripts) {
      const src = readFileSync(file, 'utf-8');
      for (const b of BANNED) {
        if (b.re.test(src)) violations.push(`${file}\n    → ${b.name}. ${b.hint}`);
      }
    }
    expect(
      violations,
      `Hand-built SSH found in module scripts:\n  ${violations.join('\n  ')}`,
    ).toEqual([]);
  });
});
