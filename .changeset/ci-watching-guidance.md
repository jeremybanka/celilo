---
---

Docs only — no package release.

CLAUDE.md now says how to WATCH a CI run, not just that the API is reachable:
pin the run identity (dispatch returns no run id, so "latest run" is wrong in
exactly the window you poll in), and verify the artifact rather than the run's
verdict — a green run published nothing (#543) and a failing run had already
published everything (#544), in the same evening.
