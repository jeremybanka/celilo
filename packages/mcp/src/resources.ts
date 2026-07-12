/**
 * MCP resources — grounding context (Slice 3, design D5).
 *
 * Two kinds:
 *  1. Shipped inventory/glossary docs (static, versioned with the CLI) — see docs.ts.
 *  2. LIVE resources gathered on demand from the running fleet via the RO
 *     principal: current module list, capability graph, system status, recent
 *     events. Each is a thin read round trip through `runRemoteCapture` (same
 *     seam the tools use), so tests exercise them without real SSH.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import type { RemoteTransport } from '@celilo/core';
import { type Config, remoteDest } from './config';
import { docResources, readDoc } from './docs';
import { runRemoteCapture } from './transport';

/** A live resource: a URI + the RO command whose captured output it serves. */
interface LiveResource {
  uri: string;
  name: string;
  title: string;
  description: string;
  argv: string[];
}

const LIVE_RESOURCES: LiveResource[] = [
  {
    uri: 'celilo://live/modules',
    name: 'live-modules',
    title: 'Deployed modules (live)',
    description: 'Current module list and states on the configured celilo server.',
    argv: ['module', 'list'],
  },
  {
    uri: 'celilo://live/capabilities',
    name: 'live-capabilities',
    title: 'Capability graph (live)',
    description: 'Registered module capabilities — the cross-module wiring on the server.',
    argv: ['capability', 'list'],
  },
  {
    uri: 'celilo://live/status',
    name: 'live-status',
    title: 'System status (live)',
    description: 'System and module status snapshot from the configured celilo server.',
    argv: ['status'],
  },
  {
    uri: 'celilo://live/events',
    name: 'live-events',
    title: 'Recent events (live)',
    description: 'The most recent events from the celilo event bus.',
    argv: ['events', 'tail', '--limit', '20'],
  },
];

function textResource(uri: string, text: string, mimeType: string): ReadResourceResult {
  return { contents: [{ uri, mimeType, text }] };
}

/**
 * Register the shipped docs and the live-gather resources on `server`.
 * `opts.openTransport` is injectable so tests run the live round trips without SSH.
 */
export function registerResources(
  server: McpServer,
  config: Config,
  opts: { openTransport?: (dest: string) => RemoteTransport } = {},
): void {
  for (const doc of docResources()) {
    server.registerResource(
      doc.name,
      doc.uri,
      { title: doc.title, description: doc.description, mimeType: 'text/markdown' },
      async (): Promise<ReadResourceResult> => textResource(doc.uri, readDoc(doc), 'text/markdown'),
    );
  }

  for (const res of LIVE_RESOURCES) {
    server.registerResource(
      res.name,
      res.uri,
      { title: res.title, description: res.description, mimeType: 'text/plain' },
      async (): Promise<ReadResourceResult> => {
        if (!config.roKeyPath) {
          return textResource(
            res.uri,
            'No read-only key configured. Run `celilo-mcp auth setup` and grant celilo-mcp-ro on the server.',
            'text/plain',
          );
        }
        const result = await runRemoteCapture(remoteDest(config), res.argv, config.roKeyPath, opts);
        return textResource(
          res.uri,
          result.output || `(no output, exit ${result.exitCode})`,
          'text/plain',
        );
      },
    );
  }
}
