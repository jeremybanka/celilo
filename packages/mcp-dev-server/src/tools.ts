/**
 * The authoring tools. Each is a thin adapter over a surface that already
 * exists: the capability registry + contracts (@celilo/capabilities), the
 * bundled hook table, `celilo module check` (subprocess), and the scaffolder.
 */

import { KNOWN_CAPABILITY_NAMES } from '@celilo/capabilities';
import { capabilityInfo, listCapabilities } from './capabilities';
import { CONTRACT_VERSION, HOOK_CONTRACT } from './hook-contract';
import { type ScaffoldOptions, scaffoldModule } from './scaffold';
import { readCapabilitySource } from './sources';

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => unknown | Promise<unknown>;
}

const HOOK_NAMES = Object.keys(HOOK_CONTRACT);

/** `celilo module check --json <path>` → structured report. */
function validateManifest(args: Record<string, unknown>): unknown {
  const path = String(args.path ?? '.');
  const bin = process.env.CELILO_BIN ?? 'celilo';
  let proc: { stdout: Uint8Array; stderr: Uint8Array; exitCode: number | null };
  try {
    proc = Bun.spawnSync([bin, 'module', 'check', '--json', path], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (e) {
    return {
      ok: false,
      error: `could not run '${bin} module check'`,
      detail: e instanceof Error ? e.message : String(e),
      hint: 'Is the celilo CLI (@celilo/cli) installed and on PATH? Override the binary with the CELILO_BIN env var.',
    };
  }
  const out = new TextDecoder().decode(proc.stdout).trim();
  const errOut = new TextDecoder().decode(proc.stderr).trim();
  if (!out) {
    return {
      ok: false,
      error: 'celilo module check produced no output',
      stderr: errOut,
      hint: 'Is the celilo CLI installed and on PATH (CELILO_BIN to override)?',
    };
  }
  try {
    const report = JSON.parse(out) as {
      summary?: { fail?: number; warn?: number };
    };
    const passed = (report.summary?.fail ?? 0) === 0;
    return { ok: passed, report };
  } catch {
    return {
      ok: false,
      error: 'celilo module check did not emit JSON',
      raw: out,
      stderr: errOut,
      hint: 'Does this celilo version support `module check --json`?',
    };
  }
}

function describeCapability(args: Record<string, unknown>): unknown {
  const name = String(args.name ?? '');
  const info = capabilityInfo(name);
  if (!info) {
    return { error: `unknown capability '${name}'`, known: KNOWN_CAPABILITY_NAMES };
  }
  const contract = readCapabilitySource(name);
  return {
    ...info,
    contract:
      contract ??
      '(raw TypeScript contract not available in this environment — install @celilo/capabilities or run from a celilo checkout)',
    contractResource: `capability://${name}`,
  };
}

function describeHook(args: Record<string, unknown>): unknown {
  const name = String(args.name ?? '');
  const sig = HOOK_CONTRACT[name];
  if (!sig) return { error: `unknown hook '${name}'`, known: HOOK_NAMES };
  return { name, contractVersion: CONTRACT_VERSION, ...sig };
}

export const TOOLS: ToolDef[] = [
  {
    name: 'list_capabilities',
    description:
      'List every celilo capability a module can PROVIDE or REQUIRE, with its contract version, a one-line summary, and which core module(s) provide it.',
    inputSchema: { type: 'object', properties: {} },
    handler: () => listCapabilities(),
  },
  {
    name: 'describe_capability',
    description:
      "Full detail for one capability: its contract version, provider module(s), and the RAW TypeScript interface (the source-of-truth data + method contract). Read this before wiring a module's provides/requires.",
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: {
          type: 'string',
          enum: [...KNOWN_CAPABILITY_NAMES],
          description: 'Capability name, e.g. public_web.',
        },
      },
    },
    handler: describeCapability,
  },
  {
    name: 'list_hooks',
    description:
      'List every lifecycle hook a module can implement, with its purpose and whether it has required inputs/outputs.',
    inputSchema: { type: 'object', properties: {} },
    handler: () =>
      HOOK_NAMES.map((name) => {
        const h = HOOK_CONTRACT[name];
        return {
          name,
          purpose: h?.purpose,
          requiredInputs: Object.entries(h?.inputs ?? {})
            .filter(([, v]) => v.required)
            .map(([k]) => k),
          requiredOutputs: Object.entries(h?.outputs ?? {})
            .filter(([, v]) => v.required)
            .map(([k]) => k),
        };
      }),
  },
  {
    name: 'describe_hook',
    description:
      "Full contract for one lifecycle hook: its purpose and exact inputs/outputs (with which are required). Use before writing a hook so you return the shape celilo's executor enforces.",
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', enum: HOOK_NAMES, description: 'Hook name, e.g. on_install.' },
      },
    },
    handler: describeHook,
  },
  {
    name: 'validate_manifest',
    description:
      "Validate a module directory against the celilo framework (runs `celilo module check`): manifest schema, contract versions, capability names, bundled deps, git hygiene, and TypeScript build. Returns a structured pass/fail report. Run until it's clean.",
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: {
          type: 'string',
          description: 'Path to the module directory (the one containing manifest.yml).',
        },
      },
    },
    handler: validateManifest,
  },
  {
    name: 'scaffold_module',
    description:
      'Generate a minimal, capability-wired celilo module skeleton: manifest.yml + celilo/types.d.ts + scripts/ hooks in the TESTABLE injectable-deps shape, each with a passing unit test alongside it, plus a cele2e e2e stub in tests/ (no e2e/ dir, per current conventions). Designed to pass validate_manifest and `bun test` out of the box.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Module id, kebab-case (e.g. my-app).' },
        targetDir: {
          type: 'string',
          description: 'Where to create the module dir. Defaults to ./<id> under the cwd.',
        },
        name: { type: 'string', description: 'Human-readable module name.' },
        description: { type: 'string', description: 'One-line description.' },
        zone: {
          type: 'string',
          enum: ['upstream', 'internal', 'dmz', 'app', 'secure', 'secure-mgmt', 'external'],
          description: 'Placement/security zone for the host (default app). Ignored if hostless.',
        },
        requires: {
          type: 'array',
          items: { type: 'string', enum: [...KNOWN_CAPABILITY_NAMES] },
          description: 'Capabilities this module CONSUMES.',
        },
        provides: {
          type: 'array',
          items: { type: 'string', enum: [...KNOWN_CAPABILITY_NAMES] },
          description:
            'Capabilities this module PROVIDES (emits the manifest block; you write the factory).',
        },
        hooks: {
          type: 'array',
          items: { type: 'string' },
          description: 'Lifecycle hooks to stub (default: on_install, health_check).',
        },
        hostless: {
          type: 'boolean',
          description: 'Omit requires.system — a module that only runs a hook, no host of its own.',
        },
        force: {
          type: 'boolean',
          description: 'Overwrite files if the target dir already exists.',
        },
      },
    },
    handler: (args) => scaffoldModule(args as unknown as ScaffoldOptions),
  },
];
