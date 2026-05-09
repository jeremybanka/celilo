/**
 * `celilo system doctor` — diagnose system-level health for celilo:
 *   1. System prerequisites (ansible, terraform, ssh, etc.) present
 *      and at supported versions.
 *   2. @celilo/* version drift between the running CLI and the
 *      surrounding workspace (if any).
 *
 * The canonical failures this catches:
 *   - "I just installed celilo on a fresh box but module install is
 *     erroring with a child-process exit 127." → prereq section.
 *   - "I edited the workspace but my global celilo is still running
 *     an older published version." → drift section.
 *
 * Renamed from top-level `celilo doctor` (Phase 0; no alias kept) to
 * fit alongside `system init`, `system audit`, `system config`. See
 * apps/celilo/designs/PREREQ_DETECTION.md.
 *
 * Drift resolution strategy:
 *   - The running CLI's package.json comes from a relative import —
 *     that anchors us to whatever copy of `@celilo/cli` is actually
 *     executing (workspace TS source or globally-installed
 *     node_modules tree).
 *   - For each `@celilo/*` dependency, we ask the runtime where it
 *     resolves the package's `package.json` and read the version
 *     there.
 *   - If we can find a workspace root by walking up from
 *     `process.cwd()`, we read each `packages/*\/package.json` and
 *     flag anything where the loaded version is older than the
 *     workspace.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import cliPkg from '../../../package.json' with { type: 'json' };
import { checkAllPrerequisites, failingPrerequisites } from '../../system/prereqs';
import type { CommandResult } from '../types';

interface CeliloPkgInfo {
  name: string;
  declaredRange: string;
  loadedVersion: string | null;
  loadedFrom: string | null;
  resolveError: string | null;
}

interface WorkspaceVersion {
  name: string;
  version: string;
  path: string;
}

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
};

/**
 * Discover every `@celilo/*` entry in the running CLI's package.json
 * dependencies and resolve where each one is actually loaded from.
 */
function inspectCeliloDeps(): CeliloPkgInfo[] {
  const deps: Record<string, string> = {
    ...((cliPkg as { dependencies?: Record<string, string> }).dependencies ?? {}),
  };
  const celiloDeps = Object.entries(deps)
    .filter(([name]) => name.startsWith('@celilo/'))
    .sort(([a], [b]) => a.localeCompare(b));

  const require = createRequire(import.meta.url);

  return celiloDeps.map(([name, declaredRange]) => {
    try {
      const pkgJsonPath = require.resolve(`${name}/package.json`);
      const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as { version: string };
      return {
        name,
        declaredRange,
        loadedVersion: pkg.version,
        loadedFrom: dirname(pkgJsonPath),
        resolveError: null,
      };
    } catch (err) {
      return {
        name,
        declaredRange,
        loadedVersion: null,
        loadedFrom: null,
        resolveError: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

/**
 * Walk up from `start` until we find a `package.json` whose `workspaces`
 * key is non-empty. Returns the directory containing that file or null.
 */
function findWorkspaceRoot(start: string): string | null {
  let dir = resolve(start);
  while (true) {
    const candidate = join(dir, 'package.json');
    if (existsSync(candidate)) {
      try {
        const pkg = JSON.parse(readFileSync(candidate, 'utf-8')) as {
          workspaces?: string[] | { packages?: string[] };
        };
        const workspaces = Array.isArray(pkg.workspaces)
          ? pkg.workspaces
          : (pkg.workspaces?.packages ?? []);
        if (workspaces.length > 0) return dir;
      } catch {
        /* malformed package.json — keep walking */
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Read every `@celilo/*` package.json in the workspace and return the
 * version each one declares. Used to compare against what the running
 * CLI actually loaded.
 */
function collectWorkspaceVersions(workspaceRoot: string): WorkspaceVersion[] {
  const out: WorkspaceVersion[] = [];
  // Hard-code the two glob roots used in this monorepo to avoid pulling
  // in a glob library. Both directories are scanned the same way: read
  // each immediate child, look for a package.json that names a @celilo/*
  // package.
  for (const dir of ['packages', 'apps']) {
    const root = join(workspaceRoot, dir);
    if (!existsSync(root)) continue;
    for (const entry of readSubdirs(root)) {
      const pkgJsonPath = join(root, entry, 'package.json');
      if (!existsSync(pkgJsonPath)) continue;
      try {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as {
          name?: string;
          version?: string;
        };
        if (pkg.name?.startsWith('@celilo/') && pkg.version) {
          out.push({ name: pkg.name, version: pkg.version, path: join(root, entry) });
        }
      } catch {
        /* skip malformed */
      }
    }
  }
  return out;
}

function readSubdirs(dir: string): string[] {
  // node:fs readdirSync — keep stdlib, no extra deps.
  // Hidden dirs filtered out.
  try {
    const fs = require('node:fs') as typeof import('node:fs');
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/**
 * Compare two semver-ish version strings. Returns -1 if a < b, 0 if
 * equal, 1 if a > b. Tolerates non-numeric prerelease tags by comparing
 * them as strings after the numeric segments.
 *
 * Exported for unit testing.
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => v.replace(/^[v=]+/, '').split(/[.+-]/);
  const aParts = split(a);
  const bParts = split(b);
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const ap = aParts[i] ?? '0';
    const bp = bParts[i] ?? '0';
    const an = Number(ap);
    const bn = Number(bp);
    if (!Number.isNaN(an) && !Number.isNaN(bn)) {
      if (an !== bn) return an < bn ? -1 : 1;
    } else if (ap !== bp) {
      return ap < bp ? -1 : 1;
    }
  }
  return 0;
}

interface DriftedDep {
  name: string;
  loadedVersion: string;
  workspaceVersion: string;
  workspacePath: string;
}

/**
 * Run a command, capture stdout/stderr, return whether it succeeded.
 * Used for the `bun link` calls that --fix orchestrates.
 */
function runCommand(
  cmd: string,
  args: string[],
  cwd: string,
): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf-8' });
  return {
    ok: r.status === 0,
    stdout: (r.stdout ?? '').trim(),
    stderr: (r.stderr ?? '').trim(),
  };
}

/**
 * Repair drift by `bun link`-ing each drifted package from the
 * workspace into the running CLI's package directory.
 *
 * Two-step bun link workflow:
 *   1. From each workspace package dir: `bun link` registers it
 *      globally under its package name.
 *   2. From the running CLI's package dir: `bun link <pkgname>`
 *      replaces the resolved copy with the symlink to the workspace.
 *
 * `bun unlink` reverses both steps if the user wants to revert.
 *
 * Only safe to run when running from a globally-installed CLI; from
 * a workspace TS-source invocation there's nothing to repair.
 */
function applyFix(drifted: DriftedDep[], cliRoot: string): string[] {
  const lines: string[] = [];
  for (const d of drifted) {
    lines.push(`  ${d.name}: linking ${d.workspaceVersion} from ${d.workspacePath}`);

    const reg = runCommand('bun', ['link'], d.workspacePath);
    if (!reg.ok) {
      lines.push(
        `    ${ANSI.red}✗${ANSI.reset} register failed: ${reg.stderr || reg.stdout || 'no output'}`,
      );
      continue;
    }

    const link = runCommand('bun', ['link', d.name], cliRoot);
    if (!link.ok) {
      lines.push(
        `    ${ANSI.red}✗${ANSI.reset} link failed: ${link.stderr || link.stdout || 'no output'}`,
      );
      continue;
    }

    lines.push(`    ${ANSI.green}✔${ANSI.reset} linked`);
  }
  return lines;
}

/**
 * Render the system-prerequisites block: every tool from the
 * PREREQUISITES table with its detection result, formatted into the
 * doctor's output column-aligned style.
 */
function renderPrereqSection(): { lines: string[]; failingCount: number } {
  const checks = checkAllPrerequisites();
  const lines: string[] = [];

  lines.push('System prerequisites');
  // Right-pad column for alignment. Take the longest tool name +1
  // for spacing.
  const nameCol = Math.max(...checks.map((c) => c.name.length), 12);

  for (const c of checks) {
    if (c.present && c.meetsMinimum) {
      const version = c.version ? c.version : `${ANSI.dim}(version unknown)${ANSI.reset}`;
      lines.push(`  ${ANSI.green}✔${ANSI.reset} ${c.name.padEnd(nameCol)}  ${version}`);
    } else if (c.present && !c.meetsMinimum) {
      // Present but below minimum (or version-parse failed with a minimum).
      const detail = c.version ? `${c.version} — below minimum required` : 'version unreadable';
      lines.push(`  ${ANSI.yellow}⚠${ANSI.reset} ${c.name.padEnd(nameCol)}  ${detail}`);
      lines.push(`    ${ANSI.dim}install: ${c.installHint}${ANSI.reset}`);
    } else {
      // Missing entirely.
      lines.push(
        `  ${ANSI.red}✗${ANSI.reset} ${c.name.padEnd(nameCol)}  ${ANSI.dim}not installed${ANSI.reset}`,
      );
      lines.push(`    ${ANSI.dim}install: ${c.installHint}${ANSI.reset}`);
    }
  }

  return { lines, failingCount: failingPrerequisites(checks).length };
}

export async function handleSystemDoctor(
  _args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const lines: string[] = [];

  const cliVersion = (cliPkg as { version: string }).version;
  const cliName = (cliPkg as { name: string }).name;
  // Where is *this* file loaded from? Anchors the "running from" line.
  const cliRoot = resolve(dirname(new URL(import.meta.url).pathname), '../../..');
  lines.push(`${cliName} ${cliVersion}`);
  lines.push(`${ANSI.dim}running from ${cliRoot}${ANSI.reset}`);
  lines.push('');

  // System prerequisites first — they're the most common reason a
  // fresh management box can't run modules.
  const prereqResult = renderPrereqSection();
  lines.push(...prereqResult.lines);
  lines.push('');

  const workspaceRoot = findWorkspaceRoot(process.cwd());
  const workspaceVersions = workspaceRoot ? collectWorkspaceVersions(workspaceRoot) : [];
  const workspaceMap = new Map(workspaceVersions.map((w) => [w.name, w]));

  if (workspaceRoot) {
    lines.push(`workspace: ${workspaceRoot}`);
  } else {
    lines.push(`${ANSI.dim}no workspace detected from ${process.cwd()}${ANSI.reset}`);
  }
  lines.push('');

  const deps = inspectCeliloDeps();
  // Track whether anything is amiss so we can summarize and exit non-zero.
  let driftCount = 0;
  let unresolvedCount = 0;
  const drifted: DriftedDep[] = [];

  // Compute column widths for a clean table.
  const nameCol = Math.max(...deps.map((d) => d.name.length), 12);
  const declCol = Math.max(...deps.map((d) => d.declaredRange.length), 8);
  const loadedCol = Math.max(...deps.map((d) => (d.loadedVersion ?? '?').length), 8);

  lines.push(
    `  ${'package'.padEnd(nameCol)}  ${'declares'.padEnd(declCol)}  ${'loaded'.padEnd(loadedCol)}  notes`,
  );
  lines.push(`  ${'-'.repeat(nameCol)}  ${'-'.repeat(declCol)}  ${'-'.repeat(loadedCol)}  -----`);

  for (const dep of deps) {
    const loaded = dep.loadedVersion ?? '?';
    const notes: string[] = [];
    let glyph = `${ANSI.green}✔${ANSI.reset}`;

    if (dep.resolveError) {
      glyph = `${ANSI.red}✗${ANSI.reset}`;
      notes.push(`unresolved: ${dep.resolveError.split('\n')[0]}`);
      unresolvedCount++;
    } else if (dep.loadedVersion) {
      const ws = workspaceMap.get(dep.name);
      if (ws) {
        const cmp = compareVersions(dep.loadedVersion, ws.version);
        if (cmp < 0) {
          glyph = `${ANSI.yellow}⚠${ANSI.reset}`;
          notes.push(`workspace has ${ws.version} — running CLI is behind`);
          driftCount++;
          drifted.push({
            name: dep.name,
            loadedVersion: dep.loadedVersion,
            workspaceVersion: ws.version,
            workspacePath: ws.path,
          });
        } else if (cmp > 0) {
          notes.push(`workspace has ${ws.version} (older — unpublished bump?)`);
        }
      }
      if (dep.loadedFrom) {
        const shortPath = dep.loadedFrom.replace(process.env.HOME ?? '', '~');
        notes.push(`from ${shortPath}`);
      }
    }

    lines.push(
      `${glyph} ${dep.name.padEnd(nameCol)}  ${dep.declaredRange.padEnd(declCol)}  ${loaded.padEnd(loadedCol)}  ${ANSI.dim}${notes.join('; ')}${ANSI.reset}`,
    );
  }

  // Workspace packages that the CLI doesn't depend on — surface them so
  // the operator sees the full set of @celilo/* in play.
  const declaredNames = new Set(deps.map((d) => d.name));
  const extras = workspaceVersions.filter((w) => !declaredNames.has(w.name));
  if (extras.length > 0) {
    lines.push('');
    lines.push(`${ANSI.dim}other workspace packages (not depended on by this CLI):${ANSI.reset}`);
    for (const w of extras) {
      lines.push(`  ${w.name} ${w.version}  ${ANSI.dim}${w.path}${ANSI.reset}`);
    }
  }

  lines.push('');

  const fix = flags.fix === true;

  if (fix && drifted.length > 0) {
    lines.push(`Repairing ${drifted.length} drifted package(s) with \`bun link\`:`);
    lines.push(...applyFix(drifted, cliRoot));
    lines.push('');
    lines.push(
      `${ANSI.dim}Re-run \`celilo system doctor\` to verify; \`bun unlink\` from each workspace dir reverses.${ANSI.reset}`,
    );
    // Note: --fix only addresses drift, not missing prereqs. If prereqs
    // failed, surface that even on a successful --fix run.
    if (prereqResult.failingCount > 0) {
      return {
        success: false,
        error: `${prereqResult.failingCount} system prerequisite(s) missing or below minimum — install before running celilo`,
        details: lines.join('\n'),
      };
    }
    return {
      success: true,
      message: lines.join('\n'),
      rawOutput: true,
    };
  }

  if (fix && drifted.length === 0) {
    lines.push(`${ANSI.dim}--fix: nothing to repair.${ANSI.reset}`);
  }

  if (driftCount > 0 || unresolvedCount > 0 || prereqResult.failingCount > 0) {
    const summary: string[] = [];
    if (prereqResult.failingCount > 0) {
      summary.push(`${prereqResult.failingCount} prerequisite(s) missing/below-minimum`);
    }
    if (driftCount > 0) summary.push(`${driftCount} package(s) behind workspace`);
    if (unresolvedCount > 0) summary.push(`${unresolvedCount} unresolved`);
    if (drifted.length > 0) {
      lines.push(
        `${ANSI.dim}Run \`celilo system doctor --fix\` to bun-link drifted packages from the workspace.${ANSI.reset}`,
      );
    }
    // Distinguish prereq-only from drift-only from both — the
    // operator's next move is different.
    const errorPrefix =
      driftCount === 0 && unresolvedCount === 0
        ? 'System prerequisites missing'
        : prereqResult.failingCount === 0
          ? 'Drift detected'
          : 'Issues detected';
    return {
      success: false,
      error: `${errorPrefix}: ${summary.join(', ')}`,
      details: lines.join('\n'),
    };
  }

  lines.push(`${ANSI.green}OK${ANSI.reset} — no issues detected`);
  return {
    success: true,
    message: lines.join('\n'),
    rawOutput: true,
  };
}
