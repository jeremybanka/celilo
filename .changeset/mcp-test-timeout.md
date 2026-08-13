---
'@celilo/mcp': patch
---

Run the `@celilo/mcp` suite with `--timeout 30000` instead of bun's 5s default,
matching `@celilo/event-bus`. Its tests stand up an MCP client over a transport,
which is milliseconds of work locally and comfortably over 5s on a loaded CI
runner — producing timeouts that read as regressions in whatever PR happens to
be open.
