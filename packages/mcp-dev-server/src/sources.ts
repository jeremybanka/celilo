/**
 * Locating the on-disk sources the server serves.
 *
 * The capability CONTRACTS are read as raw `.ts` straight out of the installed
 * `@celilo/capabilities` (which ships its `src/` — Bun runs .ts directly), so
 * `describe_capability` works in any repo that installed the package. The DOCS
 * (and the manifest schema) are copied into this package's own `docs/` at
 * prepack (package.json#prepack) so a bare `npm i @celilo/mcp-dev-server` serves
 * them; a monorepo checkout reads the live canonical files instead, and an
 * installed `@celilo/cli` is still honoured. Anything that can't be resolved is
 * simply omitted (callers treat `null` as "not available here").
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Directory of an installed package, via its always-resolvable package.json, or null. */
function packageDir(pkg: string): string | null {
  try {
    return dirname(Bun.resolveSync(`${pkg}/package.json`, import.meta.dir));
  } catch {
    return null;
  }
}

let _capsDir: string | null | undefined;
/** `@celilo/capabilities` package root (holds `src/<cap>.ts`). */
export function capabilitiesDir(): string | null {
  if (_capsDir === undefined) _capsDir = packageDir('@celilo/capabilities');
  return _capsDir;
}

let _cliDir: string | null | undefined;
/** `@celilo/cli` package root (ships MODULE_PRIMITIVES.md etc.), or null if not installed. */
export function cliDir(): string | null {
  if (_cliDir === undefined) _cliDir = packageDir('@celilo/cli');
  return _cliDir;
}

function computeRepoRoot(): string | null {
  const override = process.env.CELILO_REPO_ROOT;
  if (override && existsSync(join(override, 'apps/celilo'))) return resolve(override);
  let dir = import.meta.dir;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, 'apps/celilo')) && existsSync(join(dir, 'packages/capabilities'))) {
      return dir;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

let _repoRoot: string | null | undefined;
/** The celilo monorepo root (dir with both apps/celilo and packages/capabilities), or null. */
export function repoRoot(): string | null {
  if (_repoRoot === undefined) _repoRoot = computeRepoRoot();
  return _repoRoot;
}

/** Kebab file name for a capability (public_web → public-web.ts). */
export function capabilityFile(name: string): string {
  return `${name.replace(/_/g, '-')}.ts`;
}

/** Raw TypeScript contract for a capability, or null if the package/file is missing. */
export function readCapabilitySource(name: string): string | null {
  const caps =
    capabilitiesDir() ?? (repoRoot() ? join(repoRoot() as string, 'packages/capabilities') : null);
  if (!caps) return null;
  const path = join(caps, 'src', capabilityFile(name));
  return existsSync(path) ? readFileSync(path, 'utf-8') : null;
}

/**
 * Docs copied into this package at prepack. Last-resort fallback on purpose: a
 * monorepo checkout must serve the LIVE canonical file, never a stale copy left
 * behind by a local `bun pm pack`.
 */
const bundledDocsDir = resolve(import.meta.dir, '../docs');

function firstExisting(candidates: string[]): string | null {
  for (const p of candidates) {
    if (existsSync(p)) return readFileSync(p, 'utf-8');
  }
  return null;
}

/**
 * Resolve a shipped/authoring doc by trying, in order: the installed
 * `@celilo/cli` root, then the monorepo (`apps/celilo/<name>`, `reference/<name>`,
 * then repo-root `<name>`), then this package's bundled `docs/` (the only one
 * that exists in a bare consumer install). Null if it can't be found here.
 */
export function readDoc(name: string): string | null {
  const candidates: string[] = [];
  const cli = cliDir();
  if (cli) candidates.push(join(cli, name));
  const root = repoRoot();
  if (root) {
    candidates.push(join(root, 'apps/celilo', name));
    candidates.push(join(root, 'reference', name));
    candidates.push(join(root, name));
  }
  candidates.push(join(bundledDocsDir, name));
  return firstExisting(candidates);
}

/** The generated manifest JSON schema (repo-root /schemas, else bundled), or null. */
export function readManifestSchema(): string | null {
  const name = 'module-manifest.schema.json';
  const root = repoRoot();
  return firstExisting([
    ...(root ? [join(root, 'schemas', name)] : []),
    join(bundledDocsDir, name),
  ]);
}
