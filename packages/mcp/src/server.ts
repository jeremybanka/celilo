/**
 * Celilo MCP stdio server (Slice 1, design D4/D8).
 *
 * A stdio MCP server (official @modelcontextprotocol/sdk) that drives a remote
 * celilo server over the typed SSH API. Slice 1 exposes one proving tool,
 * `celilo_status`, which does the full RO round trip — the tool surface derived
 * from the live command registry arrives in Slice 2.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { RemoteTransport } from '@celilo/core';
import { type Config, loadConfig, remoteDest } from './config';
import { type RemoteResult, runRemoteCapture } from './transport';

const SERVER_INFO = { name: 'celilo-mcp', version: '0.1.0' };

/** A tool result carrying the structured remote round-trip payload. */
function toolResult(result: RemoteResult): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    isError: !result.success,
  };
}

function configError(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/**
 * Build the MCP server for a config. `openTransport` is injectable so tests can
 * exercise `celilo_status` end-to-end without real SSH.
 */
export function createServer(
  config: Config,
  opts: { openTransport?: (dest: string) => RemoteTransport } = {},
): McpServer {
  const server = new McpServer(SERVER_INFO);

  server.registerTool(
    'celilo_status',
    {
      title: 'Celilo status',
      description:
        'Show system and module status on the configured celilo server. Read-only — routes through the celilo-mcp-ro principal. Returns the structured round-trip result (success, exit code, captured output).',
    },
    async (): Promise<CallToolResult> => {
      if (!config.roKeyPath) {
        return configError(
          'No read-only key configured. Run `celilo-mcp auth setup` and grant celilo-mcp-ro on the server.',
        );
      }
      const result = await runRemoteCapture(remoteDest(config), ['status'], config.roKeyPath, opts);
      return toolResult(result);
    },
  );

  return server;
}

/** Load config and run the stdio server (the default `celilo-mcp` entry). */
export async function startServer(): Promise<void> {
  const config = loadConfig();
  const server = createServer(config);
  process.stderr.write(`[celilo-mcp] ready — server=${remoteDest(config)}\n`);
  await server.connect(new StdioServerTransport());
}
