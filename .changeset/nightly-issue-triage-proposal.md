---
---

Design proposal and docs only — no package release. `openspec/changes/nightly-issue-triage/`
proposes `/celilo-triage`, a bounded two-phase session that nominates small,
well-specified issues for operator approval and implements approved ones as reviewed
pull requests. Also corrects `CLAUDE.md`'s e2e baseline rule, whose headline banned
same-worktree baselining outright when the real hazard is editing during a run
(celilo#957).
