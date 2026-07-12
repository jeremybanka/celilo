# @celilo/core

Lightweight shared core for Celilo CLI tools. Holds the three self-contained
transport modules a consumer needs to drive celilo over the wire without pulling
in the full `@celilo/cli` (and its Ink/React/drizzle/aws-sdk transitive deps):

- `command-registry.ts` — `COMMANDS` and the `CommandDef`/`ArgDef`/`FlagDef` types.
- `protocol.ts` — versioned NDJSON tagged union + `translateOutputLine`.
- `remote-client.ts` — `resolveRemote`, `runRemoteClient` (drive the CLI over SSH).

One source of truth, imported by both `@celilo/cli` and `@celilo/mcp`.
