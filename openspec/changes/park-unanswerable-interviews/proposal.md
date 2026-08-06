## Why

An interview question that no one can answer is currently *destroyed* rather than left
standing, and the operator has no instrument that would show it either way.

The 0.18.0 rollout is the worked example. Driven over the MCP, `celilo module update`
skipped a breaking `iptables 1.0.2+9 → 2.0.0+1` update and reported `Skipped 1 breaking
update(s) (operator declined)` with exit 0. Nobody declined; nobody was asked. PR #607
fixed the fabrication — the client no longer invents an answer from its `defaultValue` —
but it closed the hole by having the client reply on the bus with `{error}`, and that
reply carries `replyFor: event.id`. **It consumes the query.** So the question still
vanishes, and the rollout still stops with nobody able to act on it.

Two facts, both established by experiment rather than by reading, set the size of this
change:

1. **`busInterview` already parks.** `timeoutMs: 0` is not merely written down; a real
   `module update` sweep was watched sitting on an unanswered confirm for 3 seconds,
   still alive, and then resuming and correctly using an answer emitted by event id
   afterwards (`apps/celilo/src/services/bus-interview-park.test.ts`). A blocked command
   therefore needs **no state serialization** — it never dies. This change is about
   *session lifetime and re-attach*, not checkpointing. Had this gone the other way the
   design would be several times larger, which is why it was proven first.

2. **`celilo events list-pending` cannot see a parked interview.** It is
   `bus.pendingDeliveries()`, which reads the `deliveries` table (subscriber fan-out);
   an unanswered interview is a row in `events` awaiting a correlated reply. Different
   table, different concept. The original report's "`list-pending` returned `[]` before
   AND after" was never evidence about the interview at all. There is today **no command
   that lists unanswered interview queries** — `events reply`'s own documentation tells
   operators to go read the log with `events tail --type 'config.required.*'`.

So the failure is not one bug but three: the question is consumed, no instrument shows
it, and no caller can wait for it across a returned session.

**A rule worth carrying out of this.** Two instruments were trusted by name in the course
of diagnosing this — `events resume` (assumed to be command resume; it is the
crash-recovery sweep) and `list-pending` (assumed to show unanswered questions; it shows
subscriber deliveries). The generalisable form is narrower than "read the code": *a
command that **reports** state is more dangerous to trust by its name than one that
**changes** state.* A wrong mutator usually errors. A wrong reporter returns a plausible
empty answer — and `[]` reads as knowledge, not as a category error. Both wrong turns here
began with an empty result that looked like a finding.

Note for anyone starting from the issue text: **`celilo events resume` is not command
resume.** Despite the name it is the crash-recovery sweep that resets stuck `running`
deliveries to `pending` (`apps/celilo/src/cli/commands/events.ts:373`). Nothing today
resumes a partially-executed command.

## What Changes

- **An unanswerable interview parks instead of being consumed.** When a responder cannot
  reach a decider it stops replying `{error}` on the bus. The query stays unanswered and
  the blocked command stays parked — which is already `busInterview`'s designed
  behaviour, so this is a removal, not a mechanism.
- **A parked command survives its caller leaving.** `api-serve` keeps the command child
  alive when the ssh session ends, registered in a server-side session registry keyed by
  a session id. Today `runRemoteClient` calls `transport.kill()` and the child dies with
  sshd.
- **New protocol messages**: a server→client `blocked` (session id, query event id, the
  question) and a client→server `attach` (re-join a running session's output stream).
  `cancel` — already noted as deferred in `protocol.ts:37` — is finished here, because a
  parked session needs a way to be abandoned deliberately.
- **The MCP returns rather than hangs.** A tool call whose command parks returns
  `{blocked, sessionId, eventId, question}`. The driver answers with the existing
  `celilo_events_reply <id> <value>` and collects the outcome with a new attach tool.
  Pre-staged `answers` (PR #607) still short-circuits the common case where the caller
  already knows the answer; parking is the fallback for when the answerer is someone
  else.
- **An instrument that can actually see it**: `celilo events list-unanswered` lists query
  events with no correlated reply — scope/key, age, and the blocked session. This is the
  gap `list-pending` was wrongly assumed to cover.
- **Parked-forever gets a bound and an owner.** A parked session is not free: it holds a
  child process, possibly a module-operation lock, and an invisible decision. Sessions
  carry a TTL and an owning principal; on expiry the session is reaped, the query is
  answered as `abandoned` (distinct from both *declined* and *unanswered*), and the
  command fails with a message naming what was never decided. The existing
  `module operations` abandonment machinery is the precedent — it releases locks whose
  holder is gone and keeps the row as history.

## Non-goals

- Command-state checkpointing or serialization. Fact 1 above makes it unnecessary.
- Answering questions automatically from policy. A responder must *decide*; pre-staged
  `answers` and a human are both deciders, a default is not.
- Reworking the deploy interview families (config/secret/ensure/aspect) to route over the
  remote responder — still the follow-up recorded at `remote-responder.ts:10-12`.
- Any change to `busInterview`'s wait semantics.

## Risks

- **A parked session is a held resource.** Mitigated by the TTL + reaper above; the
  failure mode to design against is a fleet quietly accumulating parked sessions holding
  module-operation locks, which is exactly the 20-day lock outage `module operations`
  was built for.
- **`api-serve` outliving sshd** changes the process model. The child currently dies with
  the session, which is a safety property as well as a bug; detaching it needs the reaper
  to be load-bearing, not decorative.
- **Verification depends on a live path this change cannot self-test.** Whether #607
  already fixed the MCP session wedge (#606) is still inference from ordering, and the
  same will be true here: the recurrence gates below are unit-level, and someone must
  drive a real MCP session to confirm.
