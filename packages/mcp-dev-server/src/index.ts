#!/usr/bin/env bun
/**
 * celilo developer MCP server — the module-authoring companion.
 *
 * Where @celilo/mcp-server drives e2e RUNS, this server helps a developer
 * ADAPT an application into a celilo module: it delivers celilo's authoring
 * knowledge (capability + hook contracts, the manifest schema, the primitives
 * guide) into the developer's OWN repo — where the celilo monorepo isn't
 * checked out — and offers a few authoring ACTIONS (validate a manifest,
 * scaffold a capability-wired module).
 *
 * Minimal Model Context Protocol server over stdio: newline-delimited JSON-RPC
 * 2.0 (the MCP stdio transport). Hand-rolled rather than pulling the MCP SDK —
 * the surface we need is `initialize`, `tools/list`, `tools/call`,
 * `resources/list`, `resources/read`, `ping` — a few dozen lines, and it keeps
 * the tool dependency-light (matching @celilo/mcp-server's choice).
 *
 * Knowledge is served as RESOURCES (resources.ts); actions are TOOLS (tools.ts).
 */

import { readResource, resourceList } from './resources';
import { TOOLS } from './tools';

const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'celilo-dev', version: '0.1.0' };

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

function ok(id: JsonRpcMessage['id'], result: unknown): JsonRpcMessage {
  return { jsonrpc: '2.0', id, result };
}
function err(id: JsonRpcMessage['id'], code: number, message: string): JsonRpcMessage {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Handle a single JSON-RPC message. Returns a response message, or null for
 * notifications (no id / initialized / cancelled) which get no reply.
 */
export async function handleMessage(msg: JsonRpcMessage): Promise<JsonRpcMessage | null> {
  const { method, id } = msg;
  const isNotification = id === undefined || id === null;

  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: (msg.params?.protocolVersion as string) ?? PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {} },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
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
        const result = await tool.handler(argsIn);
        return ok(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return ok(id, { content: [{ type: 'text', text: `Error: ${message}` }], isError: true });
      }
    }
    case 'resources/list':
      return ok(id, { resources: resourceList() });
    case 'resources/read': {
      const uri = msg.params?.uri as string;
      try {
        const contents = await readResource(uri);
        return ok(id, { contents });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return err(id, -32602, message);
      }
    }
    default:
      if (isNotification) return null;
      return err(id, -32601, `method not found: ${method}`);
  }
}

/** MCP `instructions` — teaches a coding agent the authoring workflow up front. */
const INSTRUCTIONS = `This server helps you adapt an application into a **celilo module**.

Workflow to make a module "Just Work" the first time it deploys:
1. Read the resource **guide://module-development** and **guide://primitives** first.
2. Decide which capabilities your module PROVIDES and/or REQUIRES:
   call **list_capabilities**, then **describe_capability** for each — the raw
   TypeScript contract is the source of truth for the data shape.
3. Learn the hook lifecycle with **list_hooks** / **describe_hook**. Module hooks
   reach remote machines ONLY through the typed primitives (never hand-built ssh).
4. **scaffold_module** to generate a manifest.yml + scripts/ wired to the
   capabilities you chose. Each hook comes in the testable injectable-deps shape
   with a **unit test alongside it**, plus a **cele2e e2e stub** in tests/.
5. Install the hook deps and run **bun test** — the generated unit tests must pass.
   Keep them green as you fill in the hook bodies; flesh out the e2e stub.
6. Run **validate_manifest** until it passes. A module isn't done until its tests
   pass and validate_manifest is clean.
7. When you re-publish after a change, set the version FIRST: bump
   \`manifest.yml#version\` (\`X.Y.Z\`) for any content/behavior change — a bug fix is a
   **patch** (0.1.0 → 0.1.1), new backward-compatible behavior is a **minor**, a
   breaking change is a **major**. Read the "Module Versioning" section of
   **guide://module-development** before you publish.

Rules baked into celilo you must respect (the resources explain each):
- Modules never import from the celilo backend — only \`@celilo/capabilities\`.
- Module hooks never hand-build SSH — use the remote-ops primitives.
- **celilo GENERATES secrets; a human never invents one.** Declare
  \`generate: { method: random, length: 32 }\` on the secret and celilo mints AND
  STORES it; read it back with \`celilo module secret get <module-id> <key>\`.
  Reserve \`secret set\` for a credential somebody ELSE issued (an ISP router
  login, a registrar password) or one that must match something off-fleet.
  "A generated password nothing knows is unusable" is the trap — generated is
  only unusable when it is also DISCARDED, and celilo does not discard it.
- Sizing is infra state, not module config; requires.system is the MINIMUM.
- Identifiers are kebab-case; users never see UUIDs.
- Versioning: bump \`manifest.yml#version\` for a content change; the \`+N\` suffix is
  an AUTO-assigned build/recipe revision (you never write it), NOT a content bump —
  leaving \`version:\` unchanged on a fix ships \`0.1.0+2\`, which consumers can't
  require. See **guide://module-development**.`;

function main(): void {
  process.stderr.write('[celilo-dev-mcp] ready — module-authoring MCP server\n');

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
      // Each message resolves independently; responses may interleave, which is
      // fine for JSON-RPC (the client correlates by id).
      handleMessage(msg).then((response) => {
        if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
      });
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

if (import.meta.main) main();
