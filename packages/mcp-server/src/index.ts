#!/usr/bin/env bun
/**
 * celilo MCP server (ce-24n).
 *
 * A minimal Model Context Protocol server over stdio: newline-delimited
 * JSON-RPC 2.0 (the MCP stdio transport). Hand-rolled rather than pulling
 * the MCP SDK — the protocol surface we need is `initialize`, `tools/list`,
 * `tools/call` and `ping`, which is a few dozen lines and keeps this dev
 * tool dependency-light and out of the published consumer bundle.
 *
 * Tools (see tools.ts): start_run, run_status, run_result, stop_run, env_check.
 */

import {
  type ToolContext,
  envCheck,
  resolveContext,
  runResult,
  runStatus,
  startRun,
  stopRun,
} from './tools';

const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'celilo-e2e', version: '0.1.0' };

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (ctx: ToolContext, args: Record<string, unknown>) => unknown;
}

const TOOLS: ToolDef[] = [
  {
    name: 'start_run',
    description:
      'Start a detached cele2e e2e run and return its runId immediately (does not block for the 5-30min run). Pre-checks the run-lock; if busy, returns the holder instead of spawning. Poll with run_status / run_result.',
    inputSchema: {
      type: 'object',
      properties: {
        test: {
          type: 'string',
          description: 'Test name or module path. Omit when using a full-suite flag like --all.',
        },
        flags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Extra cele2e flags, e.g. ["--all"], ["--keep"], ["--published"].',
        },
        cwd: {
          type: 'string',
          description: 'cwd for test discovery. Defaults to the server cwd (infra repo root).',
        },
      },
    },
    handler: (ctx, a) => startRun(ctx, a as Parameters<typeof startRun>[1]),
  },
  {
    name: 'run_status',
    description:
      'Lightweight snapshot of a run: running (with per-test progress) / passed / completed-with-failures / failed / unknown. Reads the event bus, never the ANSI log.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string', description: 'runId returned by start_run.' } },
    },
    handler: (ctx, a) => runStatus(ctx, String(a.runId)),
  },
  {
    name: 'run_result',
    description:
      'Final structured result of a run: pass/fail counts, resultsDir, and the failure stage (failing test name + logDir) if it failed. Returns status "running"/"unknown" if not finished.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string', description: 'runId returned by start_run.' } },
    },
    handler: (ctx, a) => runResult(ctx, String(a.runId)),
  },
  {
    name: 'stop_run',
    description:
      'Stop e2e work: tears down the network via `cele2e down` (default, also releases the lock), or set teardown=false to only release the run-lock (`cele2e release`) — e.g. for a kept stack.',
    inputSchema: {
      type: 'object',
      properties: {
        teardown: {
          type: 'boolean',
          description: 'true (default) = cele2e down; false = release lock only.',
        },
      },
    },
    handler: (ctx, a) => stopRun(ctx, a as { teardown?: boolean }),
  },
  {
    name: 'env_check',
    description:
      'One-call environment report: run-lock holder, docker VM (cpu/mem/version), shared-infra health, management image + baked celilo CLI version vs published npm version, packaged netapps, and npm-consumer staging. Best-effort per section.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: 'Directory to inspect for npm-consumer staging. Defaults to server cwd.',
        },
        skipDeep: {
          type: 'boolean',
          description: 'Skip the slower docker-run CLI-version probe and npm lookup.',
        },
      },
    },
    handler: (ctx, a) => envCheck(ctx, a as { cwd?: string; skipDeep?: boolean }),
  },
];

function ok(id: JsonRpcMessage['id'], result: unknown): JsonRpcMessage {
  return { jsonrpc: '2.0', id, result };
}
function err(id: JsonRpcMessage['id'], code: number, message: string): JsonRpcMessage {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Handle a single JSON-RPC message. Returns a response message, or null
 * for notifications (no id / initialized) which get no reply.
 */
export function handleMessage(msg: JsonRpcMessage, ctx: ToolContext): JsonRpcMessage | null {
  const { method, id } = msg;
  const isNotification = id === undefined || id === null;

  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: (msg.params?.protocolVersion as string) ?? PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    case 'tools/call': {
      const name = msg.params?.name as string;
      const argsIn = (msg.params?.arguments as Record<string, unknown>) ?? {};
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return err(id, -32602, `unknown tool: ${name}`);
      try {
        const result = tool.handler(ctx, argsIn);
        return ok(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return ok(id, { content: [{ type: 'text', text: `Error: ${message}` }], isError: true });
      }
    }
    default:
      if (isNotification) return null;
      return err(id, -32601, `method not found: ${method}`);
  }
}

function main(): void {
  const ctx = resolveContext();
  process.stderr.write(`[celilo-mcp] ready — bus=${ctx.busPath} e2e=${ctx.e2ePkgDir}\n`);

  let buffer = '';
  process.stdin.setEncoding('utf-8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    // Newline-delimited JSON-RPC (MCP stdio transport): one message per line.
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
      if (!line) continue;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify(err(null, -32700, 'parse error'))}\n`);
        continue;
      }
      const response = handleMessage(msg, ctx);
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

if (import.meta.main) main();
