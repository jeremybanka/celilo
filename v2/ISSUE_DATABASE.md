# Issue Database — moved to Forgejo

**This local YAML issue database has been retired.** As of 2026-06-27, all
tracked tech-debt, audits, and design defects live as **issues in the Forgejo
`celilo/celilo` project**:

> https://git.celilo.computer/celilo/celilo/issues

## What moved

The 162 tickets that lived under `v2/issues/` (150 active + 12 archived) were
migrated to Forgejo issues, preserving:

- **Titles** — now Forgejo-native (no `ISS-NNNN` prefix); Forgejo owns the
  canonical issue number.
- **State** — `open`/`in-progress` → open issues (in-progress also carries an
  `in-progress` label); `resolved`/`wontfix` → closed issues.
- **Metadata** — `category:*` and `severity:*` as labels; `summary`, `scope`,
  `acceptance` (as task lists), `related`, and `notes` in the issue body.
- **Provenance** — every issue body ends with `> Migrated from ISS-NNNN …` so
  the old ids remain searchable. Old cross-references (`ISS-0143`, etc.) in
  docs/code resolve via Forgejo issue search.

## Filing new issues

See **CLAUDE.md → Issue Filing Protocol**. In short: create issues directly in
the Forgejo `celilo/celilo` project (web UI or the `gitea`/Forgejo MCP tools),
not as files in this repo.
