/**
 * Build @celilo/mcp into a single self-contained Node bundle.
 *
 * Bun is used only at BUILD time (this script); the OUTPUT runs on plain Node —
 * `dist/celilo-mcp.mjs` with a `#!/usr/bin/env node` shebang, all deps
 * (@modelcontextprotocol/sdk, zod, @celilo/core, @celilo/cli-display) inlined,
 * so `npx -y @celilo/mcp` needs nothing but Node. Also copies the three
 * grounding docs into `dist/docs/` so the D5 resources resolve from the
 * published package (see docs.ts `docsBaseDir`).
 *
 * Runs on `bun run build` and automatically on `prepack` (npm pack / publish).
 */

import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const pkgDir = import.meta.dir;
const repoRoot = join(pkgDir, '..', '..');
const dist = join(pkgDir, 'dist');
const outFile = join(dist, 'celilo-mcp.mjs');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const result = await Bun.build({
  entrypoints: [join(pkgDir, 'src/index.ts')],
  target: 'node',
  format: 'esm',
  outdir: dist,
  naming: 'celilo-mcp.mjs',
  minify: false,
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error('bun build failed');
}

// Prepend the Node shebang and make it executable (npx/`bin` needs both).
const bundled = readFileSync(outFile, 'utf8').replace(/^#!.*\n/, '');
writeFileSync(outFile, `#!/usr/bin/env node\n${bundled}`);
chmodSync(outFile, 0o755);

// Bundle the grounding docs so resources resolve from the published package.
// Keys mirror docs.ts DOC_SPECS relPaths (base = dist/docs).
const docs = [
  'apps/celilo/CELILO_SUBSYSTEMS.md',
  'apps/celilo/CELILO_CORE_MODULES.md',
  'GLOSSARY.md',
];
for (const rel of docs) {
  const dest = join(dist, 'docs', rel);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join(repoRoot, rel), dest);
}

console.log(`✓ built ${outFile} (+ ${docs.length} grounding docs in dist/docs/)`);
