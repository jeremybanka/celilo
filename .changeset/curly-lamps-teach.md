---
---

No package release. Docs only.

`CLAUDE.md`'s Publishing Protocol now leads with the fact that releases run in
CI (`release.yml`) and points at `/celilo-release`. It previously documented
only the local `bun run publish` path, including a "When you (Claude) are
driving the publish" section — and being always-loaded, it was routing agents
into a local publish that needs credentials only CI holds. The local path is now
framed as the escape hatch it is.

The `/celilo-release` skill is re-verified against `main` at `d669afff`, three
weeks after its last check. Corrected: the reason `release.yml` is
dispatch-only (the 2026-08-16 operator decision, not celilo#215); the
`Checkout`-timeout guidance (`--network host` is ignored by the runner, and the
recurrence was a leaked cele2e stack claiming the dmz subnet, #539 — not a flake
to re-fire through); the delivery guard now always running and keyed on apt
rather than npm (`abc4a96f`). Added: `scripts/release-state.ts` as the way to
ask what a dispatch will do, `should_publish` covering the module registry as
well as npm (celilo#649), and the `bun.lock` regeneration in the version commit
(#550).
