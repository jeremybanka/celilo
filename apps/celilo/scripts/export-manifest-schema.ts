#!/usr/bin/env bun
/**
 * Exports the Zod ModuleManifestSchema to a JSON Schema file
 * at <repo-root>/schemas/module-manifest.schema.json.
 *
 * Usage:
 *   bun run scripts/export-manifest-schema.ts          # write the file
 *   bun run scripts/export-manifest-schema.ts --check  # compare against committed file, exit 1 on drift
 *
 * The committed JSON Schema powers IDE validation (red underlines, hover docs)
 * for modules/* /manifest.yml in editors that consume the YAML Language Server,
 * including VSCode + the redhat.vscode-yaml extension.
 *
 * NOTE: zod-to-json-schema cannot represent custom .refine() / .superRefine()
 * logic. Cross-field rules in the Zod schema (e.g. build.command XOR build.script)
 * still run at module import time via validateManifest() but will not surface
 * as editor errors. The IDE catches structural problems; the runtime validator
 * catches semantic ones.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { ModuleManifestSchema } from '../src/manifest/schema';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..', '..');
const OUTPUT_PATH = resolve(REPO_ROOT, 'schemas', 'module-manifest.schema.json');

/**
 * Recursively removes `additionalProperties: false` from every object schema
 * in the tree.
 *
 * Why: zod-to-json-schema emits `additionalProperties: false` for every
 * z.object({...}). But Zod's default mode is `strip`, NOT `strict`: at runtime
 * Zod silently drops unknown keys instead of rejecting them. To keep the
 * exported JSON Schema in sync with Zod's runtime behavior, we strip the
 * additionalProperties marker EVERYWHERE by default and then explicitly
 * re-assert it at locations that are intentionally `.strict()` in the Zod
 * source (see `STRICT_PATHS` below).
 *
 * Phase 2 of MANIFEST_V2 will introduce the contract-version concept and
 * may eventually tighten more of the schema; at that point STRICT_PATHS
 * grows, or this post-processor goes away entirely.
 */
function relaxAdditionalProperties(node: unknown): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) relaxAdditionalProperties(item);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.additionalProperties === false) {
    delete obj.additionalProperties;
  }
  for (const value of Object.values(obj)) {
    relaxAdditionalProperties(value);
  }
}

/**
 * JSON-pointer-style paths inside the generated schema where Zod uses
 * `.strict()` and we want the JSON Schema to remain strict so the IDE rejects
 * unknown keys. The path is rooted at the top of the generated object.
 *
 * Keep this list in sync with the `.strict()` calls in
 * `apps/celilo/src/manifest/schema.ts`.
 */
const STRICT_PATHS: ReadonlyArray<readonly string[]> = [
  // Root ModuleManifestSchema — rejects unknown top-level keys.
  [],
  // hooks block — rejects unknown hook names like `on_poop`.
  ['properties', 'hooks'],
  // requires.networks entries — a requirement NAMES a network and carries no
  // value, so `subnet:` has to underline in the editor, not just fail at import.
  ['properties', 'requires', 'properties', 'networks', 'items'],
];

function reassertStrictAtPath(root: unknown, path: readonly string[]): void {
  let node: unknown = root;
  for (const segment of path) {
    if (node === null || typeof node !== 'object') return;
    node = (node as Record<string, unknown>)[segment];
  }
  if (node === null || typeof node !== 'object') return;
  (node as Record<string, unknown>).additionalProperties = false;
}

function generate(): string {
  const jsonSchema = zodToJsonSchema(ModuleManifestSchema, {
    target: 'jsonSchema7',
  });

  relaxAdditionalProperties(jsonSchema);
  for (const path of STRICT_PATHS) {
    reassertStrictAtPath(jsonSchema, path);
  }

  // Add metadata at the root level for editor hover docs and traceability.
  const annotated = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://github.com/psbanka/infra/schemas/module-manifest.schema.json',
    title: 'Celilo Module Manifest',
    description:
      'Schema for modules/<id>/manifest.yml. See reference/MODULE_DEVELOPMENT_GUIDE.md for the full module authoring guide and field-by-field reference. Generated from apps/celilo/src/manifest/schema.ts via `bun run export:schema` — do not edit by hand.',
    ...jsonSchema,
  };

  // Pretty-print with trailing newline so the file diffs cleanly across runs.
  return `${JSON.stringify(annotated, null, 2)}\n`;
}

function main(): void {
  const checkMode = process.argv.includes('--check');
  const generated = generate();

  if (checkMode) {
    let committed: string;
    try {
      committed = readFileSync(OUTPUT_PATH, 'utf-8');
    } catch (error) {
      console.error(
        `❌ Schema file missing at ${OUTPUT_PATH}. Run 'bun run export:schema' to create it.`,
      );
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }

    if (committed !== generated) {
      console.error(
        `❌ ${OUTPUT_PATH} is out of sync with src/manifest/schema.ts. Run 'bun run export:schema' to regenerate.`,
      );
      process.exit(1);
    }

    console.log(`✓ ${OUTPUT_PATH} is in sync with src/manifest/schema.ts`);
    return;
  }

  writeFileSync(OUTPUT_PATH, generated);
  console.log(`✓ Wrote ${OUTPUT_PATH}`);
}

main();
