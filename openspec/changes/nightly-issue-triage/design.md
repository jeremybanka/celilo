# Nightly issue triage and automated fixing

## Context

celilo's issue log is healthy — issues are filed with `## Scope` and `## Acceptance`
sections, labelled `severity:*` and `category:*`, and they accumulate faster than they
are closed. What is missing is anything that works the bottom of the list. The top gets
worked because it is on fire; the bottom is where a one-line deletion sits for four
months warning on every Ansible run.

Three facts from reading the current log shaped this design:

1. **There is no effort signal.** The label set is `severity:high|medium|low` and
   `category:bug|design|docs|enhancement|feature|policy|task|tech-debt|tooling|codegen`,
   plus `in-progress` and one initiative label. Nothing records size. Effort must be
   judged from the body.
2. **`## Acceptance` is a better autonomy signal than severity.** An issue that ends
   with a checkable task list naming files, symbols, and greps is one an agent can
   finish and *prove* it finished. That proof is the whole game: a fix nobody can check
   is a liability, however small the diff.
3. **Five open issues carry no labels at all** (celilo#934, #929, #928, #889, #838). A
   label-only filter would skip them silently, which is the failure mode where an
   automation looks like it is working and is not.

## User's Vision

Run it nightly or on demand. Tell it "work for three hours." Wake up to a handful of
pull requests, each closing a real issue, each green, each small enough to review over
coffee. Nothing merged without a human. Nothing surprising.

## Design Decisions

### D1 — Two phases with a human gate between them

The agent applies `autofix-candidate` to issues it judges workable, and comments its
one-line rationale plus the gate it intends to prove the fix with. It works only issues
carrying `autofix-approved`, which only an operator applies.

Rejected: letting the agent judge and act in one pass. The judgment "is this safe to do
unattended" is the entire risk surface of this feature, and it is exactly the judgment an
agent is worst at auditing in itself. Splitting it costs a few minutes of label-skimming
and converts every bad nomination from a bad pull request into a label you decline to
apply.

Two labels rather than one because both states are load-bearing: "the agent thinks this
qualifies" and "the operator agrees" are different facts, and the first is worth keeping
visible so the nomination criteria can be tuned against real misses.

### D2 — Nominate on specificity, rank on severity

An issue is nominated only if **all** of these hold:

- it has an `## Acceptance` section containing at least one checkbox;
- its `## Scope` names concrete files, symbols, or greps;
- it is not `category:design` — those are conversations, not tasks;
- it does not carry `in-progress`;
- its acceptance can be proven by a gate that already exists, or by a test the agent
  can write and baseline honestly (D7);
- nothing in the body asks a question or presents an unresolved choice;
- it does not fall in an excluded domain (D3).

Among nominees, order by severity, then by age. Severity is a ranking key, not a filter.

### D3 — Excluded domains, never nominated

Regardless of how small the diff looks: the security model, secrets and vault handling,
authentication and authorization defaults, network zone semantics, database migrations,
and publish or release configuration. These are the areas where a plausible-looking
change is most likely to be quietly wrong, and where celilo's own standards already
require an operator decision rather than a silent one in code.

### D4 — Budget is wall-clock or issue count, never turns

`/celilo-triage 3h` or `/celilo-triage 5 issues`. The agent stamps a start time and
compares against `date +%s` at each iteration boundary.

"Work for X turns" was requested and is deliberately not implemented. The agent has no
reliable view of its own turn count, so a turn budget would be a number it reports
rather than a number it honours — the same class of defect as a gate nobody has seen
fail. Wall-clock and issue count are both directly observable.

The budget is checked **between** issues, never mid-issue. A half-finished issue is
worse than an unstarted one, so an issue that starts gets finished or gets cleanly
abandoned (D8).

### D5 — One worktree per issue

`git worktree add ~/.herdr/worktrees/celilo/triage-<issue>` off current `origin/main`,
removed once the pull request is open. Two reasons. The operator's working tree is never
touched by a background session, and the worktree must live under `~` because Docker
Desktop only bind-mounts shared host paths — a worktree in `/tmp` gets empty mounts and
the e2e rig fails in a way that reads like a product bug.

### D6 — The e2e gate: classify, wait, never force, always release

Classify each approved issue when it is claimed. It is **e2e-class** if its likely diff
touches what `CLAUDE.md` already names: `modules/`, e2e infrastructure, the deploy flow,
the capability system, Ansible generation, or anything that can move a golden file.
Everything else trusts the fast gates plus CI.

For an e2e-class issue the agent implements the fix, runs the fast gates, then polls
`cele2e status --json` before running the suite. The lock is machine-global and the
operator may hold it.

- **Busy** — park this issue's branch as a draft pull request, move to the next issue,
  and re-poll at the top of each subsequent iteration. Waiting idle burns budget doing
  nothing; the queue is the waiting room.
- **Free** — take the lock, run `cele2e build-infra` first (the decision list in
  `CLAUDE.md` governs; default to rebuilding when uncertain, because a run against stale
  images is the classic trap), then the named suite. `--keep` is allowed and often
  correct — a live stack is far cheaper to probe than a re-fire, and `CLAUDE.md` is
  explicit that exhausting the live system beats re-running. What is forbidden is
  *ending* while still holding it: the session releases with `cele2e release` (lock only,
  stack survives) or `cele2e down` (teardown and release) before it finishes and before
  it abandons an issue. `down` deletes the ssh-keys volume, so the next run needs a
  `build-infra` — prefer `release` unless the stack itself needs clearing.
- **SUSPECT** — a live PID that has stopped heartbeating. Report it and do nothing.
  Killing someone's build is the operator's call.
- **Budget exhausted while still parked** — open the pull request undrafted with an
  explicit line in the body: `e2e NOT RUN — run-lock held by <holder> for <age>`. An
  unverified change reaching review marked unverified is fine. One reaching review
  looking verified is the failure this whole section exists to prevent.

### D7 — New e2e suites are allowed, under a mandatory test-first protocol

The rig executes the CLI from the working tree, so the behaviour a suite observes is
whatever is on disk when each stage runs, not when the run started. The recorded
incident (celilo#902) was a run fired thirty seconds before the first implementation
edit: by the time its fourth stage executed, the fix was on disk, and the run read as a
clean baseline.

The condition there is *edits landing during the run*, not *same worktree*. That
distinction decides this design. The rule it implies is narrow — **do not edit while a
run is in flight** — and it is a rule a human breaks structurally, because five minutes
of waiting is intolerable and the editor is right there. A session working a queue has
the opposite disposition: D6 already parks work and switches while waiting on the lock,
so strict serialisation is its default rather than its discipline.

So the protocol is test-first in a single worktree:

1. Write only the new suite. Commit it alone.
2. Take the lock, `build-infra` if the decision list calls for it, run to completion.
   **Make no edit of any kind until the run returns.**
3. Confirm the red is the *assertion*, not a compile error, a missing fixture value, or
   a stage-one setup failure. A staged suite reports a stage-one fixture error as N
   failures when it is one defect, so read the FIRST failure only. This is where `--keep`
   earns its place: probe the live stack rather than re-firing.
4. Write the fix. Commit.
5. Run again. Expect green. Release the lock.

Two runs and one or two `build-infra`s, against the separate-worktree recipe's two runs
*plus* a fresh checkout and a full `bun run setup`. Test-first is both cheaper and more
honest, and it never holds the lock for a second checkout.

The separate-worktree recipe stays as the documented fallback for the one case
test-first cannot cover: baselining a suite against a tree that already carries the fix.

Two constraints bind any new suite the session writes, both easy to get lazily wrong.
It SHALL provision through a **container_service** against the proxmox simulator, never
`machine add` — the rule exists because a suite running on a pre-provisioned machine
never renders the module's Terraform template and therefore cannot fail on a template
defect, which is how the caddy-internal zone bug (celilo#879) reached production through
a nine-of-nine green gate. And per-test timeout stays at five minutes or less.

Unit and integration tests need none of this. Their baseline is cheap and honest: run
the new test on the unfixed tree, watch it fail, then fix.

### D8 — Abandon cleanly, never half-fix

If an issue turns out larger than its nomination — the fix spreads past the named scope,
or a gate reveals a second defect — the agent deletes its branch, comments on the issue
saying concretely what it found and why it stopped, removes `autofix-approved`, and
moves on. A half-finished branch with no explanation is worse than no attempt.

Same for CI: three failed fix attempts on a red pull request, then stop, comment, leave
it open for a human, move on.

### D9 — Release metadata is part of "done", decided by what was touched

Every pull request needs a changeset or CI fails outright. A published workspace package
gets a real `bunx changeset` with a semver level chosen from what changed; docs, CI,
tests and tooling get `bunx changeset --empty`. A change under `modules/<id>/**` gets a
`manifest.yml#version` bump instead — never a changeset. Both, separately, when both were
touched. The agent reads `.changeset/config.json`'s `ignore` list rather than recalling
it.

### D10 — Reuse `babysit-pr` for the CI watch

The watch-and-fix-until-green loop already exists as a skill and already routes on the
forge rather than assuming GitHub. The triage skill invokes it rather than restating it.

## Implementation Plan

See `tasks.md`.

## Testing Strategy

The skill is instructions, not code, so the gates are behavioural and run against a
scratch target rather than the live issue log:

- **Nomination is dry-runnable.** `/celilo-triage --nominate-only --dry-run` prints the
  verdict and rationale per open issue and applies no labels. This is the cheap way to
  tune D2 and D3 against the real log without writing to it, and it is how the criteria
  get their first calibration pass.
- **The exclusion list gets a proof.** Run the dry-run and confirm every currently-open
  issue in an excluded domain is rejected with the domain named. A filter nobody has
  seen reject something is not a filter.
- **First live run is `--nominate-only`, no work phase.** The operator reviews the
  resulting `autofix-candidate` set before any pull request exists.
- **First work run is capped at one issue** on a nominee the operator picked by hand,
  so the worktree, gate, changeset, and pull-request path are all exercised once under
  observation before the loop runs unattended.

## Critical Files

- `.claude/skills/celilo-triage/SKILL.md` — the skill itself.
- `~/.claude/skills/babysit-pr/SKILL.md` — reused for the CI watch (D10).
- `.changeset/config.json` — read for the `ignore` list on every pull request (D9).
- `CLAUDE.md` — source of the e2e trigger list (D6), the gate commands, and the
  issue-filing protocol whose `## Acceptance` convention D2 depends on.
