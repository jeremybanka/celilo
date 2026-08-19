## Why

celilo's Forgejo issue log carries a long tail of small, well-specified defects that
never get prioritized because something bigger is always on fire. At the time of
writing that tail includes: `HookDefinition.interactive` advertising a hook mode
celilo does not implement (celilo#947), every Ansible run warning on kebab-case
group names (celilo#924), the checked-in zsh completion drifting from the command
registry (celilo#916), and doctor's `natIp` DNS check ignoring the machine pool
(celilo#884). Each is an afternoon's work at most. Collectively they are months of
accumulated friction, and none of them will ever win a scheduling argument against a
`severity:high` firewall bug.

The original framing for this work was "high-severity, low-effort issues". Reading the
issue log shows that intersection is close to empty, and for a good reason: the
`severity:high` issues are severe *because* they are deep. celilo#868 (deploying the
internal resolver leaves the firewall with no DNS), celilo#861 (the rendered egress
rule exposes the `internal` zone), celilo#902 (a base-module aspect never reaches a
system created after the provider deployed) all need judgment about the network model,
and a confidently wrong fix to any of them is worse than the bug. They are the last
issues an unattended agent should touch.

So this change targets the opposite band — **small, well-specified, mechanically
checkable** — and ranks by severity *within* that band.

The issue log has no effort or size label, so "small" cannot be queried. It has to be
judged by reading the body. The judgment is cheap and reliable for a specific reason:
celilo's own issue-filing protocol requires every issue to end with an `## Acceptance`
section written as a task list, and an issue with a concrete acceptance checklist
naming files and greps is exactly an issue an agent can finish and prove it finished.
An issue without one is a conversation, not a task.

## What Changes

- A new user-invocable skill, `celilo-triage`, SHALL run a bounded work session against
  the Forgejo issue log and produce pull requests.
- The skill SHALL operate in **two phases with a human gate between them**. It nominates
  candidates by applying an `autofix-candidate` label; it only ever *works* issues an
  operator has promoted to `autofix-approved`. The agent never self-approves.
- Work SHALL be bounded by an explicit budget expressed as wall-clock time or issue
  count. "Turns" is deliberately not offered — the agent cannot count its own turns
  honestly, and a budget it cannot measure is not a budget.
- Each issue SHALL be worked in its own git worktree, leaving the operator's working
  tree untouched.
- The e2e suite SHALL be run only when the diff touches the trigger list already
  documented in `CLAUDE.md`, and SHALL wait for the machine-global run-lock rather than
  forcing or reclaiming it. An issue whose e2e gate could not run SHALL reach review
  explicitly marked as unverified, never silently.
- A new e2e suite SHALL be authored test-first and strictly serialised — the suite is
  committed and run to red before any fix is written, with no edit made while a run is in
  flight — and SHALL provision through a container_service, never `machine add`.
- The skill SHALL stop at a green PR. Merging remains the operator's call (Rule 9.5).
- The skill SHALL NOT publish, release, or operate the live fleet. It is a repository
  agent, not a fleet agent.

## Capabilities

### New Capabilities

- `issue-triage-automation`: a bounded, two-phase autonomous work session that nominates
  small well-specified issues for approval, then implements approved ones as reviewed
  pull requests under explicit isolation, gate, and verification-honesty constraints.

### Modified Capabilities

<!-- none: additive developer tooling; no existing celilo capability contract changes. -->

## Impact

- New: `.claude/skills/celilo-triage/SKILL.md` (the skill), and two Forgejo repository
  labels, `autofix-candidate` and `autofix-approved`.
- Reuses: the existing `babysit-pr` skill for the CI watch loop rather than
  reimplementing it; the existing `cele2e status --json` lock protocol; the existing
  `## Acceptance` convention from the issue-filing protocol.
- Modified: `CLAUDE.md` gains a short pointer to the skill and to the meaning of the two
  new labels, so an operator encountering `autofix-candidate` on an issue knows what put
  it there.
- Out of scope: merging; publishing or releasing; anything reaching celilo-mgr; and any
  issue falling in the excluded domains of design.md D3.
