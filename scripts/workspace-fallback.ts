#!/usr/bin/env bun
/**
 * Resolve a module's `@celilo/*` dep from the WORKSPACE when — and only when —
 * the pinned version does not exist on the registry yet.
 *
 * Why this exists (celilo#642). Two correct designs deadlock the release:
 *
 *   - `scripts/sync-consumer-pins.ts` writes every module's `@celilo/*` pin to
 *     the workspace version in the version-packages commit, BEFORE anything
 *     publishes. It has to (#399): doing it after publish left a dirty tree
 *     that deadlocked the module-registry step "after npm had already
 *     published, leaving npm ahead of the module registry and the .deb with no
 *     way to un-publish."
 *   - `scripts/check-modules.sh` installs module deps from npm, deliberately,
 *     so a module is checked against the copy it actually bundles and runs.
 *
 * So a version-packages PR pins modules to a version that by construction
 * cannot be on npm until that PR merges. The gate asks the registry for a
 * version only the merge can create, and every such PR was red — and was being
 * merged anyway, which is worse than the redness: a gate that must be
 * overridden to ship is not a gate, and a real failure in that job rides in
 * unnoticed behind the expected one.
 *
 * The narrow escape hatch: when a pin names a version the registry does not
 * have AND that version is exactly what the workspace holds, the workspace IS
 * the artifact about to be published — same bytes, by definition. Checking
 * against it preserves the celilo#173 invariant that modules run their bundled
 * copy (a module is checked against the
 * capability code it will bundle) rather than weakening it.
 *
 * Deliberately NOT "use the workspace whenever the versions match": on an
 * ordinary PR the pins already equal the workspace version, so that rule would
 * silently route every module check away from npm and destroy the property
 * check-modules.sh exists for. The registry miss is the whole signal.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPublishPackages, readPkg } from '../apps/celilo/src/cli/commands/publish/helpers';

const REPO_ROOT = join(import.meta.dir, '..');

export interface WorkspacePackage {
  /** Package name, e.g. `@celilo/capabilities`. */
  name: string;
  /** Version the workspace currently holds. */
  version: string;
  /** Absolute path to the package directory. */
  dir: string;
}

/** One dep to redirect at the workspace copy, for a single module. */
export interface Fallback {
  name: string;
  /** The unpublished version the module pins. */
  version: string;
  /** Absolute workspace directory to install from. */
  dir: string;
}

/**
 * Strip a range operator to the bare version a pin names.
 *
 * Returns null for anything that is not a plain npm version pin — `file:`,
 * `link:`, `workspace:`, git specs, and open ranges (`*`, `latest`). Those are
 * deliberate local or floating pins and must never be rewritten: a `file:` dep
 * already points where the operator wanted, and an open range cannot be
 * "missing from the registry" in the sense this module cares about.
 */
export function bareVersionFromPin(spec: string): string | null {
  const trimmed = spec.trim();
  if (!/^[\^~=v]*\d/.test(trimmed)) return null;
  const bare = trimmed.replace(/^[\^~=v]+/, '');
  // Only exact major.minor.patch pins participate. A compound range
  // (">=1 <2") names no single version, so there is nothing to compare.
  return /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(bare) ? bare : null;
}

/**
 * Decide which of a module's deps must fall back to the workspace copy.
 *
 * Pure: `unpublished` is the already-probed set of workspace packages whose
 * current version is absent from the registry. A dep qualifies only when it
 * names one of those packages AND pins exactly that absent version.
 */
export function planFallbacks(
  dependencies: Record<string, string>,
  unpublished: WorkspacePackage[],
): Fallback[] {
  const byName = new Map(unpublished.map((p) => [p.name, p]));
  const out: Fallback[] = [];
  for (const [name, spec] of Object.entries(dependencies)) {
    const pkg = byName.get(name);
    if (!pkg) continue;
    const pinned = bareVersionFromPin(spec);
    if (pinned !== pkg.version) continue;
    out.push({ name, version: pkg.version, dir: pkg.dir });
  }
  return out;
}

/**
 * Rewrite a module package.json's dependency specs to `file:` workspace paths.
 * Pure string→string so the caller owns the I/O (and the restore).
 */
export function applyFallbacksToPackageJson(source: string, fallbacks: Fallback[]): string {
  if (fallbacks.length === 0) return source;
  const pkg = JSON.parse(source) as { dependencies?: Record<string, string> };
  if (!pkg.dependencies) return source;
  for (const fb of fallbacks) {
    pkg.dependencies[fb.name] = `file:${fb.dir}`;
  }
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

/**
 * Ask the configured registry whether `name@version` exists.
 *
 * Uses `bun pm view` rather than `npm view` because CI runs bun-only (no node,
 * no npm binary), and because it honours the same registry/proxy config the
 * subsequent `bun install` will use — a probe against a different registry
 * than the install would be worse than no probe.
 */
export function isPublished(name: string, version: string): boolean {
  const r = spawnSync('bun', ['pm', 'view', `${name}@${version}`, 'version'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: REPO_ROOT,
  });
  return r.status === 0;
}

/** Every publishable workspace package whose current version is not on the registry. */
export function listUnpublishedWorkspacePackages(
  published: (name: string, version: string) => boolean = isPublished,
): WorkspacePackage[] {
  const out: WorkspacePackage[] = [];
  for (const rel of getPublishPackages()) {
    const { name, version } = readPkg(rel);
    if (!name || !version) continue;
    if (published(name, version)) continue;
    out.push({ name, version, dir: join(REPO_ROOT, rel) });
  }
  return out;
}

// ─── CLI ───────────────────────────────────────────────────────────
//
// `unpublished`        → TSV of name/version/dir, probed once per run.
// `plan <scriptsDir>`  → TSV of the fallbacks for that module, reading the
//                        `unpublished` TSV on stdin so the probe is not
//                        repeated 22 times.

function parseUnpublishedTsv(text: string): WorkspacePackage[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, version, dir] = line.split('\t');
      return { name: name ?? '', version: version ?? '', dir: dir ?? '' };
    });
}

if (import.meta.main) {
  const [mode, arg] = process.argv.slice(2);

  if (mode === 'unpublished') {
    for (const p of listUnpublishedWorkspacePackages()) {
      console.log(`${p.name}\t${p.version}\t${p.dir}`);
    }
  } else if (mode === 'plan') {
    if (!arg) {
      console.error('usage: workspace-fallback.ts plan <module-scripts-dir> < unpublished.tsv');
      process.exit(2);
    }
    const unpublished = parseUnpublishedTsv(readFileSync(0, 'utf-8'));
    const pkg = JSON.parse(readFileSync(join(arg, 'package.json'), 'utf-8')) as {
      dependencies?: Record<string, string>;
    };
    for (const fb of planFallbacks(pkg.dependencies ?? {}, unpublished)) {
      console.log(`${fb.name}\t${fb.version}\t${fb.dir}`);
    }
  } else if (mode === 'rewrite') {
    if (!arg) {
      console.error('usage: workspace-fallback.ts rewrite <module-scripts-dir> < plan.tsv');
      process.exit(2);
    }
    const fallbacks = parseUnpublishedTsv(readFileSync(0, 'utf-8')).map((p) => ({
      name: p.name,
      version: p.version,
      dir: p.dir,
    }));
    const path = join(arg, 'package.json');
    const source = readFileSync(path, 'utf-8');
    Bun.write(path, applyFallbacksToPackageJson(source, fallbacks));
  } else {
    console.error('usage: workspace-fallback.ts <unpublished|plan|rewrite> [dir]');
    process.exit(2);
  }
}
