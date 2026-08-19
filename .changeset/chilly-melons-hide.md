---
"@celilo/cli": patch
"@celilo/mcp-dev-server": patch
---

`celilo module secret get` is now documented in `celilo module --help` and
offered by tab completion. The command already existed and worked; it was simply
undiscoverable, which is why a module shipped asking an operator to invent a
password that celilo could have generated and handed back.

The module-authoring MCP server's rule list now states the same thing to anyone
building a module: celilo generates secrets, a human never invents one. Declare
`generate:` and read the value back with `module secret get`; reserve
`secret set` for a credential somebody else issued or one that must match
something off-fleet.
