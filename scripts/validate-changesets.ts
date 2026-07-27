#!/usr/bin/env bun
/**
 * Validate that every package named in a pending changeset is real and
 * publishable (WORKSPACE_PACKAGE_GRAPH.md, changesets gap).
 *
 * `changeset-check.yml` proves a changeset FILE exists; it never checks what the
 * changeset NAMES. A changeset naming a nonexistent, misspelled, or private
 * package passes that gate, `changeset version` applies a bump nobody publishes,
 * and the release silently ships nothing. This closes that: a named package must
 * be in the derived publishable set (every non-private @celilo/* workspace
 * package) or this exits non-zero naming the offender.
 *
 * Empty changesets (`--empty`, no frontmatter package lines) are valid — they
 * declare "no package release" for docs/CI/tooling PRs.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { publishableSet, readWorkspace } from './workspace-graph';

const REPO_ROOT = join(import.meta.dir, '..');
const CHANGESET_DIR = join(REPO_ROOT, '.changeset');
const VALID_BUMPS = new Set(['patch', 'minor', 'major']);

// @celilo/e2e is published MANUALLY (too large for npm — ISS-0047), so it must
// stay in the changeset `ignore` list. An empty ignore list would silently
// version+publish it on the first release run (ce-i97 / ISS-0146 drift).
const MUST_IGNORE = ['@celilo/e2e'];

/**
 * PURE: extract the package names a changeset's frontmatter bumps. Returns []
 * for an empty changeset. Only the frontmatter block (between the first two
 * `---` fences) is scanned, and only lines of the form `"<name>": <bump>`.
 */
export function parseChangesetPackages(content: string): string[] {
  const lines = content.split('\n');
  if (lines[0]?.trim() !== '---') return [];
  const names: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') break; // end of frontmatter
    const m = lines[i].match(/^\s*["']?(@[^"':]+\/[^"':]+)["']?\s*:\s*([a-z]+)\s*$/);
    if (m && VALID_BUMPS.has(m[2])) names.push(m[1]);
  }
  return names;
}

/**
 * PURE: names that a changeset must not bump — not in the publishable set
 * (private, nonexistent, or misspelled). `publishable` is the set of derived
 * publishable package names.
 */
export function invalidChangesetPackages(named: string[], publishable: Set<string>): string[] {
  return named.filter((n) => !publishable.has(n));
}

/**
 * PURE: the changeset `ignore` list from parsed config.json (packages that
 * `changeset version` must never bump). Returns [] if the key is absent.
 */
export function changesetIgnoreList(config: unknown): string[] {
  if (typeof config !== 'object' || config === null) return [];
  const ignore = (config as { ignore?: unknown }).ignore;
  return Array.isArray(ignore) ? ignore.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * PURE: which of `required` are missing from the ignore list. Non-empty means
 * the config drifted from the manual-release convention (ce-i97).
 */
export function missingIgnoredPackages(ignore: string[], required: string[]): string[] {
  const have = new Set(ignore);
  return required.filter((n) => !have.has(n));
}

function listChangesetFiles(): string[] {
  if (!existsSync(CHANGESET_DIR)) return [];
  return readdirSync(CHANGESET_DIR)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .map((f) => join(CHANGESET_DIR, f));
}

function main(): void {
  const names = new Set(
    publishableSet(readWorkspace(REPO_ROOT))
      .map((p) => p.name)
      .filter(Boolean),
  );

  let ok = true;

  // Recurrence gate: e2e must stay ignore-listed (ce-i97). An empty ignore list
  // would mis-publish it on the first release run.
  const configPath = join(CHANGESET_DIR, 'config.json');
  const ignore = changesetIgnoreList(JSON.parse(readFileSync(configPath, 'utf-8')));
  const missing = missingIgnoredPackages(ignore, MUST_IGNORE);
  if (missing.length > 0) {
    ok = false;
    console.error(
      `✗ .changeset/config.json ignore list is missing: ${missing.join(', ')}\n` +
        `  These packages are released manually and MUST stay ignore-listed, or the ` +
        `first release run will version+publish them (ce-i97).`,
    );
  }

  for (const file of listChangesetFiles()) {
    const named = parseChangesetPackages(readFileSync(file, 'utf-8'));
    const invalid = invalidChangesetPackages(named, names);
    if (invalid.length > 0) {
      ok = false;
      const base = file.slice(file.lastIndexOf('/') + 1);
      console.error(
        `✗ ${base} names non-publishable package(s): ${invalid.join(', ')}\n` +
          `  A changeset may only bump non-private @celilo/* workspace packages. ` +
          `Fix the name, or use \`bunx changeset --empty\` for a no-release change.`,
      );
    }
  }
  if (!ok) {
    console.error('\nKnown publishable packages: ' + [...names].filter(Boolean).sort().join(', '));
    process.exit(1);
  }
  console.log('✓ all changesets name publishable packages');
}

if (import.meta.main) main();
