/**
 * Tool surface generated from the live command registry (Slice 2, design D3).
 *
 * Pure, side-effect-free projection of a fetched `CommandDef[]` into the data the
 * MCP server needs to register tools:
 *
 *  - one tool per *runnable leaf* (a command node with no subcommands),
 *  - grouped by top-level command (`celilo_module_*`, `celilo_proxmox_*`, …),
 *  - each tool's input schema built from the leaf's positional args + flags,
 *  - a read/write tag (D2) → RO/RW principal routing,
 *  - group preconditions for auto-detect gating.
 *
 * Everything here is a pure function of the registry so it's unit-testable
 * without SSH or an MCP client, and so the coverage gate can assert leaf→tool.
 */

import type { ArgDef, CommandDef, FlagDef } from '@celilo/core';
import { z } from 'zod';
import type { FleetState } from './registry-fetch';

/** A runnable leaf command flattened from the registry tree. */
export interface Leaf {
  /** Full path from a top-level command, e.g. `['module', 'list']`. */
  path: string[];
  description: string;
  args: ArgDef[];
  flags: FlagDef[];
}

/**
 * Read-only verbs. The server's authz is 2-level (`command:subcommand`), so the
 * read/write split is too: a leaf is read-only iff its *op token* — the
 * subcommand (or, for a top-level leaf, the command) — is a read verb. This
 * guarantees a read tool's op is exactly what the RO principal is granted, and
 * never routes a mutating op onto the RO key. A mixed op like `module:config`
 * (get + set) has a non-read token (`config`) → classified write → RW.
 */
export const READ_VERBS: ReadonlySet<string> = new Set([
  'list',
  'status',
  'where',
  'get',
  // Reads a deployed module's daemon journal. Read-only by construction —
  // the only remote command it can emit is `journalctl` (services/module-journal.ts).
  'journal',
  'audit',
  'commands', // the MCP's own registry fetch rides the RO key
]);

/** The 2-level authz op a leaf runs as — `command:subcommand`, or bare command. */
export function opOf(path: string[]): string {
  return path.length >= 2 ? `${path[0]}:${path[1]}` : path[0];
}

/** Token that decides read vs write: the subcommand, or the bare command. */
function opToken(path: string[]): string {
  return path.length >= 2 ? path[1] : path[0];
}

/** Is this leaf read-only (→ RO principal)? See `READ_VERBS`. */
export function isReadOnlyPath(path: string[]): boolean {
  return READ_VERBS.has(opToken(path));
}

/** MCP tool name for a leaf: `celilo_<path joined by _>` (hyphens → underscores). */
export function toolName(path: string[]): string {
  return `celilo_${path.map((s) => s.replace(/-/g, '_')).join('_')}`;
}

/** Flatten the registry tree into its runnable leaves (nodes with no subcommands). */
export function flattenLeaves(commands: CommandDef[], prefix: string[] = []): Leaf[] {
  const leaves: Leaf[] = [];
  for (const cmd of commands) {
    const path = [...prefix, cmd.name];
    if (cmd.subcommands && cmd.subcommands.length > 0) {
      leaves.push(...flattenLeaves(cmd.subcommands, path));
    } else {
      leaves.push({
        path,
        description: cmd.description,
        args: cmd.args ?? [],
        flags: cmd.flags ?? [],
      });
    }
  }
  return leaves;
}

/**
 * Build the Zod input shape for a leaf from its args + flags. Positional args are
 * required strings (variadic → optional string array); flags are optional (string
 * if they take a value, else boolean). Keys are the raw arg/flag names so argv
 * reconstruction is a straight lookup.
 *
 * ponytail: positionals are modelled required — the registry has no
 * per-arg "optional" bit. The generic `celilo_run` tool is the escape hatch for
 * the rare optional-positional case.
 */
export function buildInputShape(leaf: Leaf): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const a of leaf.args) {
    shape[a.name] = a.variadic
      ? z.array(z.string()).optional().describe(a.description)
      : z.string().describe(a.description);
  }
  for (const f of leaf.flags) {
    const base = f.takesValue ? z.string() : z.boolean();
    shape[f.name] = base.optional().describe(f.description);
  }
  return shape;
}

/** Reconstruct the celilo argv for a leaf from validated tool input. */
export function buildArgv(leaf: Leaf, input: Record<string, unknown>): string[] {
  const argv = [...leaf.path];
  for (const a of leaf.args) {
    const v = input[a.name];
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) argv.push(...v.map(String));
    else argv.push(String(v));
  }
  for (const f of leaf.flags) {
    const v = input[f.name];
    if (v === undefined || v === null) continue;
    if (f.takesValue) argv.push(`--${f.name}`, String(v));
    else if (v === true) argv.push(`--${f.name}`);
  }
  return argv;
}

/**
 * Group preconditions for auto-detect (D3). A group not listed here is always
 * surfaced; a listed group surfaces only when its predicate holds against the
 * fetched fleet state. Today only Proxmox is provider-gated — the map keeps the
 * mechanism general so new provider groups are one entry, not a code change.
 */
const GROUP_PRECONDITIONS: Record<string, (s: FleetState) => boolean> = {
  proxmox: (s) => s.providers.includes('proxmox'),
};

/** Should `group`'s tools be surfaced given the current fleet state? */
export function groupSurfaced(group: string, state: FleetState): boolean {
  const pre = GROUP_PRECONDITIONS[group];
  return pre ? pre(state) : true;
}
