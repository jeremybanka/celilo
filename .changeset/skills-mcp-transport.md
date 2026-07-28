---
---

fix(skills): celilo-deploy and celilo-release reach the server one way — MCP

Both skills resolved celilo-mgr through a per-repo pointer file
(.claude/celilo-target.json) written by celilo-setup.ts. That file is per-repo,
so any clone or git-worktree that never ran setup dead-stopped with "the
operator hasn't run setup" — even though the server was perfectly reachable.

The celilo MCP service needs no alias, no pointer file and no .claude/ config;
it is session-scoped, so it works identically from every checkout. Both skills
now mandate `mcp__celilo__*` and nothing else.

Also fixes a latent blocker: neither skill listed the MCP tools in
`allowed-tools`, so as written they could not have called them.

Empty changeset: skill/docs only, no package release.
