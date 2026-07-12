# @celilo/mcp

Operator-facing **Model Context Protocol** server that drives a remote celilo
server (celilo-mgr) over celilo's typed SSH Remote API, so an MCP client (e.g.
Claude Code) can operate the fleet with structured tools instead of screen
scraping. Design: [`v2/CELILO_MCP_SERVICE.md`](../../v2/CELILO_MCP_SERVICE.md).

> Not to be confused with `@celilo/mcp-server` — a separate dev/ops MCP server
> for orchestrating cele2e e2e runs.

## Configure (two items — D1)

`server` (host/IP or a `~/.ssh/config` alias) + `defaultUser`. These map onto
the Remote API dest `<defaultUser>@<server>`. Anything richer (port, IdentityFile,
ProxyJump) lives once in `~/.ssh/config`.

Set via `~/.config/celilo-mcp/config.json`:

```json
{ "server": "celilo-mgr", "defaultUser": "peba" }
```

…or env (`CELILO_MCP_SERVER`, `CELILO_MCP_USER`), which override the file.

## Enroll auth (dual principal — D2)

```bash
celilo-mcp auth setup
```

Generates two ed25519 keypairs on this host (private keys never leave it):

| Principal | Grant | Used for |
|---|---|---|
| `celilo-mcp-ro` | read verbs | every read tool |
| `celilo-mcp-rw` | `*` | every mutating tool |

It prints the exact `celilo api grant …` lines to run **once on the server** —
the MCP server cannot self-authorize; grants are minted server-side by an
operator, like SSH.

## Run

```bash
celilo-mcp          # stdio MCP server
```

Slice 1 exposes one proving tool, `celilo_status` (read-only round trip via the
RO principal). The full command surface is generated from the server's live
command registry in later slices.
