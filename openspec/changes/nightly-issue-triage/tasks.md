## Status

**0% done (0/27 tasks).** Archive candidate: **NO** — fully unshipped.
No skill directory, no labels, no dry-run surface exists yet.
Evidence:
- `ls .claude/skills/` → no `celilo-triage` entry.
- Repo labels are `category:*`, `severity:*`, `in-progress`, `e2e-confidence` only —
  neither `autofix-candidate` nor `autofix-approved` exists.

**Capabilities touched:** `issue-triage-automation`

## 1. Labels and operator-facing vocabulary

- [ ] 1.1 Create the `autofix-candidate` repo label (agent-applied nomination) — not found.
- [ ] 1.2 Create the `autofix-approved` repo label (operator-applied approval) — not found.
- [ ] 1.3 Add a short section to `CLAUDE.md` naming both labels, who applies each, and pointing at the skill — not found.

## 2. Skill scaffold and budget

- [ ] 2.1 Create `.claude/skills/celilo-triage/SKILL.md` with frontmatter matching house convention (`name`, `description`, `user-invocable`, `allowed-tools`) — not found.
- [ ] 2.2 Parse the budget argument: `<N>h` / `<N>m` wall-clock, or `<N> issues` — not found.
- [ ] 2.3 Stamp start time; compare `date +%s` at each iteration boundary; never check mid-issue (D4) — not found.
- [ ] 2.4 Reject a "turns" budget with a one-line explanation rather than accepting one it cannot honour (D4) — not found.

## 3. Phase A — nomination

- [ ] 3.1 List open issues via the Forgejo MCP, including unlabelled ones (D-context fact 3) — not found.
- [ ] 3.2 Implement the seven nomination criteria of D2 as an explicit ordered checklist — not found.
- [ ] 3.3 Implement the D3 excluded-domain rejection, naming the domain in the rationale — not found.
- [ ] 3.4 Apply `autofix-candidate` and comment the rationale plus the intended proving gate — not found.
- [ ] 3.5 Implement `--nominate-only` and `--dry-run` (print verdicts, write nothing) — not found.

## 4. Phase B — working an approved issue

- [ ] 4.1 Select `autofix-approved` issues, ordered by severity then age — not found.
- [ ] 4.2 Create and later remove a per-issue worktree under `~` (D5) — not found.
- [ ] 4.3 Run the fast gates from the repo root: `bunx biome check .`, `bun run check:typecheck`, `bun run check:modules`, plus directly affected tests — never a bare `bun test` — not found.
- [ ] 4.4 Write the changeset or bump `manifest.yml#version` per D9, reading `.changeset/config.json` first — not found.
- [ ] 4.5 Open the pull request against Forgejo and hand the CI watch to `babysit-pr` (D10) — not found.
- [ ] 4.6 Implement clean abandonment: delete branch, comment why, remove `autofix-approved` (D8) — not found.

## 5. The e2e gate

- [ ] 5.1 Classify each issue as e2e-class against the `CLAUDE.md` trigger list (D6) — not found.
- [ ] 5.2 Implement the lock protocol: poll `cele2e status --json`, park-and-requeue on busy, never force another session's lock, surface `SUSPECT` without reclaiming — not found.
- [ ] 5.3 Allow `--keep` for live troubleshooting; release every held lock before the session ends or abandons an issue — not found.
- [ ] 5.4 Implement the test-first protocol for a new suite: commit test alone, run to completion, make no edit while a run is in flight, confirm the red is the assertion (D7) — not found.
- [ ] 5.5 Enforce container_service provisioning and the five-minute per-test timeout for any new suite (D7) — not found.
- [ ] 5.6 Mark an unrun e2e gate explicitly in the pull-request body, naming the lock holder and age (D6) — not found.

## 6. Verification

- [ ] 6.1 Run `--nominate-only --dry-run` against the live log; confirm every excluded-domain issue is rejected with its domain named (Testing Strategy) — not done.
- [ ] 6.2 First live run is nomination-only; operator reviews the candidate set before any pull request exists — not done.
- [ ] 6.3 First work run capped at one hand-picked issue, observed end to end — not done.
