/**
 * Composite troubleshooting tools (Slice 4, design D6).
 *
 * Two READ-ONLY tools for the "quick assessment" primitive, both routed through
 * the RO principal:
 *
 *   celilo_assess_module <id> → one module's state + audit findings, correlated
 *                               into a per-module verdict.
 *   celilo_fleet_status       → every module's state + verdict, the overall
 *                               verdict, and the non-module (system/capability)
 *                               findings.
 *
 * The tool bodies are thin adapters (Rule 10.5): they call one orchestrator
 * (`assess`/`fleet` below), which gathers over the RO seam and delegates all
 * correlation to the pure, separately-tested functions in troubleshoot.ts.
 */

import type { RemoteTransport } from '@celilo/core';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { type Config, remoteDest } from './config';
import { runRemoteCapture } from './transport';
import {
  type AuditReport,
  AuditReportSchema,
  ModuleListSchema,
  type ModuleRow,
  assessModule,
  fleetStatus,
} from './troubleshoot';

type OpenTransport = (dest: string) => RemoteTransport;
type Opts = { openTransport?: OpenTransport };

function jsonResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/** Run an RO read verb and JSON-parse its captured output, or throw with context. */
async function readJson(config: Config, argv: string[], opts: Opts): Promise<unknown> {
  const result = await runRemoteCapture(remoteDest(config), argv, config.roKeyPath as string, opts);
  if (!result.success) {
    throw new Error(
      `\`celilo ${argv.join(' ')}\` failed (exit ${result.exitCode}): ${result.output}`,
    );
  }
  return JSON.parse(result.output);
}

/** Gather the audit report + module roster over the RO principal. */
async function gather(
  config: Config,
  opts: Opts,
): Promise<{ report: AuditReport; modules: ModuleRow[] }> {
  const report = AuditReportSchema.parse(await readJson(config, ['audit', '--json'], opts));
  const modules = ModuleListSchema.parse(
    await readJson(config, ['module', 'list', '--json'], opts),
  ).modules;
  return { report, modules };
}

/** Orchestrator for celilo_assess_module: gather → correlate one module. */
async function assess(config: Config, moduleId: string, opts: Opts): Promise<CallToolResult> {
  const { report, modules } = await gather(config, opts);
  return jsonResult(assessModule(report, modules, moduleId));
}

/** Orchestrator for celilo_fleet_status: gather → roll up the whole fleet. */
async function fleet(config: Config, opts: Opts): Promise<CallToolResult> {
  const { report, modules } = await gather(config, opts);
  return jsonResult(fleetStatus(report, modules));
}

const NO_RO_KEY =
  'No read-only key configured. Run `celilo-mcp auth setup` and grant celilo-mcp-ro on the server.';

/** Wrap an orchestrator: fail closed on a missing RO key, surface gather errors. */
async function guarded(
  config: Config,
  run: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  if (!config.roKeyPath) return errorResult(NO_RO_KEY);
  try {
    return await run();
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err));
  }
}

/** Register the composite troubleshooting tools on `server`. */
export function registerTroubleshootTools(
  server: McpServer,
  config: Config,
  opts: Opts = {},
): void {
  server.registerTool(
    'celilo_assess_module',
    {
      title: 'celilo assess module',
      description:
        'Quick assessment of one module: its state + version and every system-audit finding about it, correlated into a per-module verdict (READY/DRIFT/BLOCKED). Read-only — routes through celilo-mcp-ro.',
      inputSchema: { module_id: z.string().describe('Module ID, e.g. "caddy"') },
    },
    ({ module_id }: { module_id: string }): Promise<CallToolResult> =>
      guarded(config, () => assess(config, module_id, opts)),
  );

  server.registerTool(
    'celilo_fleet_status',
    {
      title: 'celilo fleet status',
      description:
        'Fleet-wide status: every installed module with its state and per-module audit verdict, the overall verdict, severity tallies, and the cross-cutting (system/capability) findings. Read-only — routes through celilo-mcp-ro.',
      inputSchema: {},
    },
    (): Promise<CallToolResult> => guarded(config, () => fleet(config, opts)),
  );
}
