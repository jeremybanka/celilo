/**
 * Locate the shipped inventory/glossary docs served as MCP resources (Slice 3,
 * design D5). These are the SAME markdown files that ship with the CLI — versioned
 * with celilo so the grounding context never drifts:
 *
 *  - CELILO_SUBSYSTEMS.md  — how modules deploy + the capability system (req 6, 7)
 *  - CELILO_CORE_MODULES.md — each module's provides/requires/role (req 7, 11)
 *  - docs/ALERTING.md      — setting up and running alerting
 *  - GLOSSARY.md           — zones, the three `internal` senses, natIp
 *
 * Resolution (see `docsBaseDir`): `$CELILO_MCP_DOCS_DIR`, else a `docs/` dir
 * shipped next to the built bundle (published package — the build copies the
 * three docs into `dist/docs/`), else the monorepo root walked up from this
 * file (dev). The two inventory docs live in `apps/celilo/` (shipped in
 * `@celilo/cli` files[]); GLOSSARY.md is at the repo root.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DocResource {
  /** Stable resource URI, e.g. `celilo://docs/subsystems`. */
  uri: string;
  name: string;
  title: string;
  description: string;
  /** Absolute path to the markdown file, once resolved. */
  path: string;
}

/** Docs relative to the resolved base, keyed by their canonical on-disk location. */
const DOC_SPECS: Array<Omit<DocResource, 'path'> & { relPath: string }> = [
  {
    uri: 'celilo://docs/subsystems',
    name: 'celilo-subsystems',
    title: 'Celilo subsystems',
    description:
      'How celilo infra primitives work (IPAM, DNS, firewall, capabilities, secrets, packaging) — how modules deploy and interact through the capability system.',
    relPath: 'apps/celilo/CELILO_SUBSYSTEMS.md',
  },
  {
    uri: 'celilo://docs/core-modules',
    name: 'celilo-core-modules',
    title: 'Celilo core modules',
    description:
      "Every shipped module's provides/requires/role — module interaction plus namecheap/DNS, IdP, and Proxmox understanding.",
    relPath: 'apps/celilo/CELILO_CORE_MODULES.md',
  },
  {
    uri: 'celilo://docs/alerting',
    name: 'celilo-alerting',
    title: 'Celilo alerting — operator guide',
    description:
      'How to set up and run alerting: people, routes, escalation policies, monitors, and what ack / silence / resolve each mean. Read this before walking an operator through alerting setup or explaining why something did or did not page.',
    relPath: 'apps/celilo/docs/ALERTING.md',
  },
  {
    uri: 'celilo://docs/glossary',
    name: 'celilo-glossary',
    title: 'Celilo glossary',
    description:
      'Terms of art: placement zones, the three senses of `internal`, natIp vs zone-side IP.',
    relPath: 'GLOSSARY.md',
  },
];

/**
 * Base dir the doc relPaths resolve against, in priority order:
 *  1. `$CELILO_MCP_DOCS_DIR` (explicit override);
 *  2. a `docs/` dir shipped next to the built bundle (the published-package
 *     case — the build copies the three docs into `dist/docs/`);
 *  3. the monorepo root, discovered by walking up from this file (dev case).
 */
export function docsBaseDir(): string {
  if (process.env.CELILO_MCP_DOCS_DIR) return process.env.CELILO_MCP_DOCS_DIR;

  const here = dirname(fileURLToPath(import.meta.url));

  // Published package: docs bundled alongside the built bin at `<dir>/docs`.
  const packaged = join(here, 'docs');
  if (existsSync(join(packaged, 'apps/celilo/CELILO_SUBSYSTEMS.md'))) return packaged;

  // Monorepo dev: walk up to the root that holds `apps/celilo/…`.
  let dir = here;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'apps/celilo/CELILO_SUBSYSTEMS.md'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Fall back to this file's dir; reads will surface a clear not-found error.
  return here;
}

/** The shipped doc resources with absolute paths resolved. */
export function docResources(base: string = docsBaseDir()): DocResource[] {
  return DOC_SPECS.map(({ relPath, ...rest }) => ({ ...rest, path: join(base, relPath) }));
}

/** Read a doc's markdown, or throw with a clear message if it isn't on disk. */
export function readDoc(doc: DocResource): string {
  if (!existsSync(doc.path)) {
    throw new Error(`Doc not found on disk: ${doc.path} (set CELILO_MCP_DOCS_DIR)`);
  }
  return readFileSync(doc.path, 'utf8');
}
