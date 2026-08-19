## ADDED Requirements

### Requirement: The agent nominates; only an operator approves

An autonomous triage session SHALL separate judging an issue workable from working it.
The agent SHALL record its judgment by applying an `autofix-candidate` label and a
comment stating its rationale and the gate it intends to prove the fix with. It SHALL
implement only issues already carrying `autofix-approved`, and SHALL NOT apply that
label to any issue under any condition.

The judgment "is this safe to do unattended" is the entire risk surface of automated
fixing, and it is the judgment an agent is least able to audit in itself. Separating the
two phases converts every bad nomination from a bad pull request into a label an
operator declines to apply.

#### Scenario: The agent judges an issue workable

- **WHEN** an issue satisfies every nomination criterion
- **THEN** the agent SHALL apply `autofix-candidate` and comment its rationale
- **AND** SHALL NOT begin implementing it in the same session

#### Scenario: No approved issues exist

- **WHEN** no open issue carries `autofix-approved`
- **THEN** the session SHALL complete the nomination phase and report that the work
  queue was empty
- **AND** SHALL NOT widen its selection to unapproved issues to fill the budget

### Requirement: Nomination turns on specificity, not severity

An issue SHALL be nominated only if it carries an `## Acceptance` section with at least
one checkbox, its `## Scope` names concrete files, symbols, or greps, it is not
`category:design`, it does not carry `in-progress`, its acceptance is provable by an
existing gate or by a test the session can write and baseline honestly, and its body
contains no unresolved question or open choice.

Severity SHALL be used to order the nominated set, never to filter it. An issue log
without an effort label cannot answer "small" by query, and severity is not a proxy for
it — in practice the most severe issues are the deepest ones.

#### Scenario: A severe issue lacks a checkable acceptance section

- **WHEN** an issue is labelled `severity:high` but has no `## Acceptance` checklist
- **THEN** it SHALL NOT be nominated
- **AND** the rationale SHALL name the missing acceptance criteria as the reason

#### Scenario: An issue carries no labels

- **WHEN** an open issue has no labels at all
- **THEN** it SHALL still be evaluated against the nomination criteria
- **AND** SHALL NOT be skipped for lacking a severity label

### Requirement: Excluded domains are never nominated

An issue SHALL NOT be nominated when its scope touches the security model, secrets or
vault handling, authentication or authorization defaults, network zone semantics,
database migrations, or publish and release configuration — regardless of how small the
change appears.

#### Scenario: A one-line change to an auth default

- **WHEN** an issue proposes a small, well-specified change to an authorization default
- **THEN** it SHALL be rejected for nomination
- **AND** the rationale SHALL name the excluded domain

### Requirement: The work budget is measurable

A session SHALL accept a budget expressed as wall-clock duration or issue count, and
SHALL evaluate it only at boundaries between issues. It SHALL NOT accept a budget
expressed in turns.

An agent cannot observe its own turn count, so a turn budget would be reported rather
than honoured. Evaluating the budget mid-issue would leave half-finished work, which is
worse than unstarted work.

#### Scenario: The budget expires mid-issue

- **WHEN** the wall-clock budget expires while an issue is being implemented
- **THEN** the session SHALL finish or cleanly abandon that issue before stopping
- **AND** SHALL NOT leave an unexplained branch or a partial fix

### Requirement: Each issue is worked in an isolated worktree under the home directory

A session SHALL implement each issue in its own git worktree created from current
`origin/main` and removed once its pull request is open. The worktree SHALL be created
under the operator's home directory.

The operator's working tree must be untouched by a background session, and Docker
Desktop bind-mounts only shared host paths — a worktree outside the home directory gets
empty mounts, and the e2e rig then fails in a way that reads as a product defect.

#### Scenario: A session runs while the operator is working

- **WHEN** a triage session implements an issue
- **THEN** the operator's checkout SHALL be unmodified
- **AND** every edit SHALL occur inside the per-issue worktree

### Requirement: The e2e gate waits for the run-lock and never forces it

A session SHALL run the e2e suite only when the diff touches modules, e2e
infrastructure, the deploy flow, the capability system, Ansible generation, or golden
files. Before running it SHALL poll the machine-global run-lock. When the lock is held
it SHALL park the issue and continue with other work rather than idling. It SHALL NOT
force, release, or reclaim a lock held by another session.

A session MAY hold a stack with `--keep` in order to troubleshoot a live environment,
which is materially cheaper than re-firing a suite. It SHALL release every lock it holds
before the session ends and before it abandons an issue.

#### Scenario: The lock is held by the operator

- **WHEN** the run-lock is held by another session
- **THEN** the triage session SHALL park that issue and proceed to the next
- **AND** SHALL re-poll the lock at the next iteration boundary

#### Scenario: The session kept a stack for troubleshooting

- **WHEN** a session holds a kept stack for diagnosis
- **THEN** it SHALL release the lock before finishing or abandoning that issue
- **AND** SHALL NOT terminate while another session would be blocked by it

#### Scenario: The lock holder is live but silent

- **WHEN** the lock status reports a live process that has stopped heartbeating
- **THEN** the session SHALL report the condition
- **AND** SHALL NOT reclaim the lock

### Requirement: An unverified change reaches review marked unverified

When a pull request's applicable e2e gate did not run, the pull-request body SHALL state
that the gate did not run and why, naming the lock holder and how long it had been held.

A change reaching review marked unverified is acceptable. One reaching review looking
verified is the failure this requirement exists to prevent, and it is indistinguishable
from success at review time.

#### Scenario: The budget expires with an e2e-class issue still parked

- **WHEN** the session ends while an e2e-class pull request has not run its suite
- **THEN** the pull-request body SHALL carry an explicit unverified notice
- **AND** the pull request SHALL NOT be presented as gate-complete

### Requirement: A new e2e suite is authored test-first and strictly serialised

When a session authors a new e2e suite it SHALL commit the suite alone, run it to
completion, and observe it fail before writing any fix. It SHALL make no edit to the
working tree while a run is in flight. It SHALL confirm that the observed failure is the
suite's own assertion rather than a compile error, a missing fixture value, or a
stage-one setup failure, reading the first failure of a staged run rather than the
failure count.

The rig executes the CLI from the working tree, so a tree mutated mid-run yields a result
that describes neither the before state nor the after state, and nothing in the output
distinguishes the two. Serialisation is what makes the baseline mean anything.

#### Scenario: A run is in flight

- **WHEN** an e2e run has started and has not returned
- **THEN** the session SHALL make no edit to the working tree
- **AND** SHALL wait for the run to complete before proceeding

#### Scenario: The baseline run fails for the wrong reason

- **WHEN** a baseline run fails on a compile error, a missing fixture value, or a
  stage-one setup failure
- **THEN** the session SHALL treat the baseline as not established
- **AND** SHALL NOT record the failure as evidence that the suite detects the defect

### Requirement: A new e2e suite provisions through a container_service

A new e2e suite SHALL provision its systems through a container_service against the
proxmox simulator, and SHALL NOT use `machine add` except to model an
operator-pre-provisioned host, stating in the suite why that is what is being modelled.
Per-test timeout SHALL remain at five minutes or less.

A suite running on a pre-provisioned machine never renders the module's Terraform
template, so it cannot fail on a template defect however thorough its assertions are.

#### Scenario: A new suite deploys a module celilo provisions itself

- **WHEN** a new suite covers a module that celilo provisions
- **THEN** the suite SHALL provision through a container_service
- **AND** SHALL NOT substitute `machine add` for convenience

### Requirement: The session stops at a green pull request

A session SHALL NOT merge a pull request, publish a package, release a module, or
operate the live fleet. Its terminal state for a successful issue is an open pull
request with green checks.

#### Scenario: A pull request goes green

- **WHEN** every check on a session-opened pull request passes
- **THEN** the session SHALL report the pull request and move to the next issue
- **AND** SHALL leave merging to the operator

### Requirement: An issue that outgrows its nomination is abandoned cleanly

When implementation reveals that an issue is larger than nominated, or three attempts
fail to turn a red pull request green, the session SHALL stop work on it, comment
concretely on what it found and why it stopped, remove `autofix-approved`, and continue
with the next issue.

#### Scenario: The fix spreads beyond the issue's stated scope

- **WHEN** a fix requires changes outside the files named in `## Scope`
- **THEN** the session SHALL abandon the branch and comment its finding
- **AND** SHALL NOT open a pull request wider than the issue described
