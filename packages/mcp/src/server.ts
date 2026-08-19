/**
 * Celilo MCP stdio server (Slice 2, design D3/D4).
 *
 * The tool surface is generated from the server's LIVE command registry
 * (`commands --json`), grouped by top-level command, filtered by what's
 * configured (auto-detect), and routed per-tool through the RO or RW principal
 * by a read/write tag. A generic `celilo_run` escape hatch guarantees any command
 * is reachable. When the configured set changes, `refresh()` toggles group
 * enablement and the SDK emits `notifications/tools/list_changed` automatically.
 */

import type { CommandDef, RemoteTransport } from '@celilo/core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { type Config, loadConfig, remoteDest } from './config';
import { registerPrompts } from './prompts';
import { type FleetState, fetchFleetState, fetchRegistry } from './registry-fetch';
import { registerResources } from './resources';
import {
  type Leaf,
  buildArgv,
  buildInputShape,
  flattenLeaves,
  groupSurfaced,
  isReadOnlyPath,
  opOf,
  toolName,
} from './tools-from-registry';
import {
  type RemoteResult,
  attachRemoteCapture,
  cancelRemoteCapture,
  runRemoteCapture,
} from './transport';
import { registerTroubleshootTools } from './troubleshoot-tools';

const SERVER_INFO = { name: 'celilo-mcp', version: '0.1.0' };

/** How often to re-detect the configured set and refresh the surface (ms). */
const REFRESH_MS = 60_000;

type OpenTransport = (dest: string) => RemoteTransport;

/** A tool result carrying the structured remote round-trip payload. */
function toolResult(result: RemoteResult): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    // A parked command is not an error: nothing failed and nobody declined. The
    // driver answers `blocked.eventId` and attaches for the outcome.
    isError: !result.success && !result.blocked,
  };
}

function configError(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/** Select the principal key for a read/write tag; null if it isn't enrolled. */
function keyFor(config: Config, readOnly: boolean): string | null {
  return (readOnly ? config.roKeyPath : config.rwKeyPath) ?? null;
}

function missingKeyError(readOnly: boolean): CallToolResult {
  const which = readOnly ? 'read-only' : 'read-write';
  const name = readOnly ? 'celilo-mcp-ro' : 'celilo-mcp-rw';
  return configError(
    `No ${which} key configured. Run \`celilo-mcp auth setup\` and grant ${name} on the server.`,
  );
}

/**
 * The `answers` input every mutating tool carries: the driver's decisions for
 * any interview question the command raises mid-run, keyed `<scope>.<key>`.
 * Without it an MCP-driven command has no way to answer, and a question it
 * cannot answer aborts the command naming the key to supply here.
 */
const ANSWERS_INPUT = z
  .record(z.string(), z.unknown())
  .optional()
  .describe(
    'Answers to interview questions this command may ask, keyed "<scope>.<key>" — e.g. {"module-upgrade:iptables.apply_breaking": true}. A question with no answer here does NOT fail the command: it parks, and the call returns {blocked: {sessionId, eventId, question, key}}. Answer it with celilo_events_reply, then celilo_session_attach.',
  );

/** Run an argv over the principal chosen by `readOnly`, returning a tool result. */
async function runTool(
  config: Config,
  argv: string[],
  readOnly: boolean,
  openTransport?: OpenTransport,
  answers?: Record<string, unknown>,
): Promise<CallToolResult> {
  const key = keyFor(config, readOnly);
  if (!key) return missingKeyError(readOnly);
  const result = await runRemoteCapture(remoteDest(config), argv, key, {
    ...(openTransport ? { openTransport } : {}),
    ...(answers ? { answers } : {}),
  });
  return toolResult(result);
}

/** A registered leaf tool plus the top-level group that gates its visibility. */
interface GroupedTool {
  group: string;
  tool: RegisteredTool;
}

export interface ServerHandle {
  server: McpServer;
  /** Re-apply auto-detect against a freshly fetched state (emits list_changed). */
  refresh: (state: FleetState) => void;
}

/**
 * Build the MCP server from a fetched registry + fleet state. Pure of I/O except
 * the injectable transport — tests pass an explicit registry/state and a fake
 * transport to exercise the whole tool → round-trip chain without SSH.
 */
export function createServer(
  config: Config,
  deps: { registry: CommandDef[]; state: FleetState; openTransport?: OpenTransport },
): ServerHandle {
  const server = new McpServer(SERVER_INFO);
  const grouped: GroupedTool[] = [];

  for (const leaf of flattenLeaves(deps.registry)) {
    grouped.push(registerLeaf(server, config, leaf, deps.openTransport));
  }

  registerRunEscapeHatch(server, config, deps.openTransport);
  registerSessionTools(server, config, deps.openTransport);

  // Composite RO troubleshooting tools (D6): correlate audit --json + roster.
  registerTroubleshootTools(
    server,
    config,
    deps.openTransport ? { openTransport: deps.openTransport } : {},
  );

  // Grounding: shipped docs + live-gather resources, and the guided prompts (D5).
  registerResources(
    server,
    config,
    deps.openTransport ? { openTransport: deps.openTransport } : {},
  );
  registerPrompts(server);

  // Apply the initial auto-detect state: hide groups whose precondition fails.
  for (const { group, tool } of grouped) {
    if (!groupSurfaced(group, deps.state)) tool.disable();
  }

  const refresh = (state: FleetState): void => {
    for (const { group, tool } of grouped) {
      const want = groupSurfaced(group, state);
      // Only toggle on change — each toggle emits a list_changed notification.
      if (tool.enabled !== want) {
        if (want) tool.enable();
        else tool.disable();
      }
    }
  };

  return { server, refresh };
}

/** Register one leaf command as a tool routed by its read/write tag. */
function registerLeaf(
  server: McpServer,
  config: Config,
  leaf: Leaf,
  openTransport?: OpenTransport,
): GroupedTool {
  const readOnly = isReadOnlyPath(leaf.path);
  const routing = readOnly
    ? 'Read-only — routes through celilo-mcp-ro.'
    : 'Mutating — routes through celilo-mcp-rw.';
  const tool = server.registerTool(
    toolName(leaf.path),
    {
      title: `celilo ${leaf.path.join(' ')}`,
      description: `${leaf.description} (\`celilo ${leaf.path.join(' ')}\`, op ${opOf(leaf.path)}). ${routing}`,
      // Read-only commands never raise an interview, so they don't carry `answers`.
      inputSchema: readOnly
        ? buildInputShape(leaf)
        : { ...buildInputShape(leaf), answers: ANSWERS_INPUT },
    },
    (args: Record<string, unknown>): Promise<CallToolResult> =>
      runTool(
        config,
        buildArgv(leaf, args),
        readOnly,
        openTransport,
        args.answers as Record<string, unknown> | undefined,
      ),
  );
  return { group: leaf.path[0], tool };
}

/**
 * The generic `celilo_run` escape hatch (D3): run any validated argv. Reachability
 * insurance for anything not modelled as a specific tool. Routes by classifying
 * the argv's leading (non-flag) tokens with the same read/write rule.
 */
function registerRunEscapeHatch(
  server: McpServer,
  config: Config,
  openTransport?: OpenTransport,
): void {
  server.registerTool(
    'celilo_run',
    {
      title: 'celilo run (escape hatch)',
      description:
        'Run any celilo command as a validated argv array (e.g. ["module","list"]). Escape hatch for anything not exposed as a specific tool. Routed read/write by the command verb.',
      inputSchema: {
        args: z.array(z.string()).min(1).describe('celilo argv, e.g. ["module","list"]'),
        answers: ANSWERS_INPUT,
      },
    },
    ({
      args,
      answers,
    }: { args: string[]; answers?: Record<string, unknown> }): Promise<CallToolResult> => {
      const positional = args.filter((a) => !a.startsWith('-'));
      return runTool(config, args, isReadOnlyPath(positional), openTransport, answers);
    },
  );
}

/**
 * The other half of a `blocked` return (celilo#609): a parked command is alive
 * server-side under a session id, and these are how a driver finishes with it.
 *
 * The loop is: tool call returns `blocked` → `celilo_events_reply <eventId>
 * <value>` (whoever can actually decide) → `celilo_session_attach <sessionId>`
 * for the buffered output and the terminal result. `celilo_session_cancel`
 * abandons it instead, without waiting for the TTL.
 *
 * Both route through the RW principal: they resume or end a mutating command,
 * and the server additionally requires the session's owning principal.
 */
function registerSessionTools(
  server: McpServer,
  config: Config,
  openTransport?: OpenTransport,
): void {
  const drive = async (
    capture: typeof attachRemoteCapture,
    sessionId: string,
  ): Promise<CallToolResult> => {
    const key = keyFor(config, false);
    if (!key) return missingKeyError(false);
    return toolResult(
      await capture(remoteDest(config), sessionId, key, openTransport ? { openTransport } : {}),
    );
  };

  server.registerTool(
    'celilo_session_attach',
    {
      title: 'celilo session attach',
      description:
        'Re-join a command that parked on an unanswered question: replays the output produced while nobody was attached and returns its terminal result. Use with the sessionId from a tool call that returned `blocked`, after answering its eventId with celilo_events_reply.',
      inputSchema: {
        sessionId: z.string().describe('Session id from a `blocked` result'),
      },
    },
    ({ sessionId }: { sessionId: string }) => drive(attachRemoteCapture, sessionId),
  );

  server.registerTool(
    'celilo_session_cancel',
    {
      title: 'celilo session cancel',
      description:
        'Abandon a parked session: its outstanding question is answered `abandoned` and the command fails naming what was never decided. Distinct from declining — nobody decided anything.',
      inputSchema: {
        sessionId: z.string().describe('Session id from a `blocked` result'),
      },
    },
    ({ sessionId }: { sessionId: string }) => drive(cancelRemoteCapture, sessionId),
  );
}

/**
 * Fetch the live registry + state, then build the server. Falls back to an empty
 * registry (just `celilo_run`) if the reads fail, so the server still starts and
 * surfaces the error rather than dying on connect.
 */
async function buildFromServer(config: Config): Promise<ServerHandle> {
  let registry: CommandDef[] = [];
  let state: FleetState = { providers: [] };
  try {
    registry = await fetchRegistry(config);
    state = await fetchFleetState(config);
  } catch (err) {
    process.stderr.write(
      `[celilo-mcp] registry/state fetch failed — starting with celilo_run only: ${
        err instanceof Error ? err.message : String(err)
      }\n`,
    );
  }
  return createServer(config, { registry, state });
}

/**
 * Run `poll` on an interval, one at a time (celilo#921).
 *
 * The one-at-a-time part is load-bearing, not tidiness. A healthy poll round
 * trip is ~8s, but a loaded server pushes it past REFRESH_MS — and an unguarded
 * interval then stacks a second ssh connection on the first, a third on those,
 * each holding an `api-serve` resident on the far end. That is a positive
 * feedback loop: more connections make the server slower, which stacks more
 * connections. It ended in an SSH lockout of celilo-mgr.
 *
 * unref so the timer never keeps the process alive on its own. Exported so the
 * no-accumulation property is testable without a server.
 */
export function startRefreshLoop(poll: () => Promise<unknown>, intervalMs = REFRESH_MS) {
  let polling = false;
  const timer = setInterval(() => {
    if (polling) return;
    polling = true;
    poll()
      .catch(() => {})
      .finally(() => {
        polling = false;
      });
  }, intervalMs);
  timer.unref?.();
  return timer;
}

/** Load config and run the stdio server (the default `celilo-mcp` entry). */
export async function startServer(): Promise<void> {
  const config = loadConfig();
  const { server, refresh } = await buildFromServer(config);

  // Periodically re-detect the configured set so a live session's surface tracks
  // the fleet (Joe adds Proxmox → celilo_proxmox_* appears).
  startRefreshLoop(() => fetchFleetState(config).then(refresh));

  process.stderr.write(`[celilo-mcp] ready — server=${remoteDest(config)}\n`);
  await server.connect(new StdioServerTransport());
}
