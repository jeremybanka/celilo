# Event Bus

## Purpose

The event bus (`@celilo/event-bus`) is a SQLite-backed, single-host publish/subscribe
system for reactive flows the capability RPC system doesn't cover — "when module X
finishes deploying, run the smoke test", "when a health check fails, page someone".
Emitters write durable events; subscribers are declarative rows whose handlers the
dispatcher wakes per event, runs to completion, and acks. It reuses SQLite (already
the system of record) so there is no new broker process, port, or service to deploy.

## Requirements

### Requirement: SQLite-backed durable event log

The bus SHALL persist events in a standalone SQLite database file on disk (by celilo
convention `<celilo data dir>/events.db`), kept separate from the celilo system db
(`celilo.db`) so the library owns its own schema and migrations and can be dropped
into any single-host project. Emitted events SHALL outlive the emitting process and
form an immutable log. Any process on the host SHALL be able to attach by opening that
file path (CLI, deploy hooks, daemons, ad-hoc scripts) and share the same events.

The schema SHALL comprise four tables: `events` (immutable log), `subscribers` (rules),
`deliveries` (work queue), and `dispatcher_heartbeat` (crash detection).

#### Scenario: Event survives emitter exit

- **WHEN** an emitter process calls `emit` and then exits
- **THEN** the event remains readable from the `events` table by any other process
  that opens the same db file

#### Scenario: Concurrent attach

- **WHEN** multiple emitters and watchers open the same events.db concurrently
- **THEN** SQLite locking SHALL serialize writes and all attached processes SHALL see
  the same events

### Requirement: Typed event registry

Event names and payloads SHALL be declared once per project via `defineEvents`, which
returns a typed registry that both emit-side and subscribe-side import. `emit` SHALL
validate the event type name (must be a registered key) and the payload (must match the
registered schema) at both compile time and runtime. Subscribe/watch/query patterns
SHALL be checked against the registered names.

#### Scenario: Misspelled event name rejected

- **WHEN** code emits an event whose type name is not a key in the registry
- **THEN** it SHALL fail to type-check, and at runtime an invalid payload SHALL be
  rejected against the schema

### Requirement: Idempotent emit via dedup key

`emit` SHALL accept an optional `dedupKey`. Two emits carrying the same `dedupKey`
SHALL result in exactly one event, enforced by a unique index on `dedup_key`.

#### Scenario: Same dedup key fires once

- **WHEN** two `emit` calls use the same `dedupKey`
- **THEN** only one event SHALL be recorded and only one set of deliveries created

### Requirement: Persistent subscribers as rows

A persistent subscriber SHALL be a row in the `subscribers` table (name, pattern,
handler, max attempts, timeout), not a running process. `subscribe` SHALL be
idempotent: re-registering with the same name updates the existing row. `unsubscribe`
SHALL remove the row and is called by `celilo module remove` — handlers do not
unsubscribe themselves.

#### Scenario: Re-subscribe updates in place

- **WHEN** `subscribe` is called twice with the same `name`
- **THEN** the second call SHALL update the existing row rather than create a duplicate

### Requirement: Subprocess and in-process handler dispatch

A subscriber row SHALL have the same shape regardless of handler mode. In the default
subprocess mode the `handler` column is a shell command spawned as `<handler>
<event_id>`. In the in-process mode the column is a symbolic name (e.g.
`inproc:caddy.cert-rotation`) that a running process binds a callback to via
`bus.onEvent(name, fn)`. The dispatcher SHALL prefer an in-process callback when one is
registered for the row's name and fall back to spawning the shell command when not. The
subscriber row SHALL outlive the in-process listener so durable subscriptions do not
drop on restart; re-registering the callback on startup rebinds it.

#### Scenario: In-process callback preferred

- **WHEN** a delivery fires for a subscriber whose name has a registered `onEvent`
  callback
- **THEN** the dispatcher SHALL invoke the callback in-process rather than spawn the
  handler command

#### Scenario: Fallback to subprocess after listener dies

- **WHEN** the in-process listener process has exited and a matching event fires
- **THEN** the subscriber row still exists and the dispatcher SHALL spawn the handler
  command instead

### Requirement: Transient in-process watch

`watch(pattern, callback)` SHALL provide live, in-process delivery for the duration of a
single invocation without writing a row to the `subscribers` table. It SHALL fire the
callback via both an in-process path and cross-process polling of the db file, and each
watch SHALL deduplicate by event id (its own `seenIds` set) so the same event is never
delivered twice to one watch. `close()` SHALL end the watch cleanly with nothing to
garbage-collect.

#### Scenario: Watch leaves no row

- **WHEN** a process calls `watch` and later `close`
- **THEN** no `subscribers` row is created or left behind

#### Scenario: Watch dedup

- **WHEN** the in-process path and the polling path both surface the same event id to
  one watch
- **THEN** the callback SHALL be invoked exactly once for that event

### Requirement: Dispatcher claims and drains deliveries

A single dispatcher process per bus SHALL be the only thing that mutates
`deliveries.status` or spawns handlers. `drainOnce` SHALL process all currently pending
deliveries and return when the queue is empty (usable as a cron tick). `runDispatcher`
SHALL run a long-lived loop that wakes on `pollIntervalMs`, claims up to `concurrency`
pending deliveries whose backoff has expired in one atomic transaction, marks them
`running`, and sleeps. Default `concurrency` SHALL be 4 so a slow handler does not block
unrelated subscribers; `concurrency: 1` isolates a handler for debugging.

#### Scenario: Atomic claim

- **WHEN** the dispatcher claims pending deliveries
- **THEN** it SHALL mark them `running` in a single transaction so no two claim passes
  take the same delivery

#### Scenario: Bounded concurrency

- **WHEN** more than `concurrency` deliveries are pending
- **THEN** the dispatcher SHALL run at most `concurrency` handlers at once

### Requirement: At-least-once delivery with retry and backoff

Delivery SHALL be at-least-once. A succeeded delivery SHALL NOT run again. A failed
delivery SHALL be retried up to `max_attempts` with exponential-backoff
`next_attempt_at`; after the last attempt it SHALL be marked `abandoned`. Because a
handler can run more than once (retries, and the dispatcher-crash race), handlers MUST
be idempotent.

#### Scenario: Retry then abandon

- **WHEN** a handler fails on every attempt
- **THEN** the delivery SHALL be retried up to `max_attempts` with growing backoff and
  then marked `abandoned` with the last error captured

#### Scenario: Success runs once

- **WHEN** a handler succeeds
- **THEN** the delivery SHALL be marked `succeeded` and never retried

### Requirement: Handler completion signals

The dispatcher SHALL determine a delivery's outcome from, in order of authority: a
linked handler emitting `_internal.delivery.succeeded`/`_internal.delivery.failed` via
the bus; an unlinked handler calling `event-bus ack`/`event-bus fail`; a subprocess exit
code fallback (0 = success, non-zero = failure with stderr tail captured); or a timeout.
A subprocess still alive past `timeout_ms` SHALL be killed and treated as a failure.
Handlers SHALL NOT receive the full payload via env — only `EVENT_TYPE` and `EVENT_ID`
are passed, and handlers fetch the payload via `getEvent(id)`.

#### Scenario: Timeout is a failure

- **WHEN** a handler subprocess is still running past its `timeout_ms`
- **THEN** the dispatcher SHALL kill it and record the delivery as failed (subject to
  retry)

#### Scenario: Exit-code fallback

- **WHEN** a handler exits without an explicit ack/fail
- **THEN** exit code 0 SHALL be treated as success and non-zero as failure with the
  stderr tail captured

### Requirement: Glob pattern matching with snake_case escape

Subscriber patterns SHALL be dot-segment globs: `*` matches exactly one segment, `**`
matches any number of segments, and a pattern with no `*` is an exact match. At
subscribe time the pattern SHALL be compiled to a SQL `LIKE` expression (a superset
pre-filter, indexable on `events.type`) and a JS regex (the authoritative precise
check). Literal `_`, `%`, and `\` in segments SHALL be escaped with `\` and matched with
`ESCAPE '\'`, so snake_case event names (e.g. `secret.required.lunacycle.admin_password`)
do not over-match.

#### Scenario: Single-segment wildcard

- **WHEN** a subscriber pattern is `deploy.completed.*`
- **THEN** it SHALL match `deploy.completed.lunacycle` but the authoritative regex SHALL
  enforce single-segment semantics that `%` alone would not

#### Scenario: Underscore treated literally

- **WHEN** a pattern contains a snake_case segment such as `admin_password`
- **THEN** the `_` SHALL be escaped so it matches a literal underscore, not any single
  character

### Requirement: Crash detection, recovery, and health

The dispatcher SHALL write a `dispatcher_heartbeat` row every poll tick. On startup it
SHALL detect a prior crash (heartbeat age beyond the expected gap), reset stuck
`running` rows to `pending`, log the count and event ids loudly, and emit
`_internal.dispatcher.recovered_from_crash` so an alert subscriber can page. A crash
SHALL never be silent. `bus.health()` SHALL report a status of `healthy`, `recovering`,
`stuck`, or `no_dispatcher` along with heartbeat age, stuck-running count, and
oldest-pending age. An optional halt-on-recovery mode (default off) SHALL refuse to
auto-start after a detected recovery until an operator runs `celilo events resume`.

#### Scenario: Recovery sweep after dispatcher crash

- **WHEN** a dispatcher dies mid-handler leaving rows stuck at `running`
- **THEN** the next dispatcher startup SHALL reset those rows to `pending`, log loudly,
  and emit `_internal.dispatcher.recovered_from_crash`

#### Scenario: Health reports no dispatcher

- **WHEN** no dispatcher heartbeat is current
- **THEN** `bus.health()` SHALL report `no_dispatcher` and `celilo events status` SHALL
  exit non-zero

### Requirement: Query/reply over pub-sub

`query` SHALL emit an event carrying a `reply_to` identifier and open a transient watch
on reply events keyed by `reply_for = <original event id>`. Responders SHALL reply by
emitting events tagged with that `reply_for`. `query` SHALL resolve when the explicit
`timeoutMs` expires or the expected count is met (`expect: 'first'`, `'all'`, or a
count). Multiple responders are allowed. There SHALL be no infinite wait.

#### Scenario: Expect first vs all

- **WHEN** a query with three responders is issued with `expect: 'all'`
- **THEN** it SHALL resolve with three replies, whereas `expect: 'first'` SHALL resolve
  on the first non-null reply

### Requirement: Retention sweep

The dispatcher's idle loop SHALL purge old data on two knobs: `events_retention_days`
(default 30) for events after all their deliveries reach a terminal state, and
`failed_retention_days` (default 90) for `abandoned` deliveries so post-mortems can find
old failures. Reply events SHALL follow their parent query event's retention.

#### Scenario: Terminal events roll off

- **WHEN** an event's deliveries have all reached a terminal state and it is older than
  `events_retention_days`
- **THEN** the background sweep SHALL remove it

### Requirement: Timer events as the scheduler surface

The running dispatcher SHALL double as celilo's scheduler. Each loop tick it SHALL emit
`timer.tick.<interval>` for a fixed menu of intervals — `5m`, `15m`, `1h`, `1d` — but
only when both (a) at least one subscriber pattern matches that type and (b) the
interval has elapsed since its last emission (tracked in the `timer_state` table, not the
retention-swept events table). Missed ticks SHALL NOT be backfilled: a bus down for a day
emits one `timer.tick.15m` on resume, not 96. The payload SHALL be
`{ interval, scheduled_at }`. Because event-driven flows assume a standing dispatcher,
celilo-mgmt SHALL install and supervise a `celilo events run` daemon and fail loudly
when `bus.health()` reports `no_dispatcher`.

#### Scenario: Tick only when subscribed and due

- **WHEN** a loop tick runs and an interval has elapsed and a subscriber matches
  `timer.tick.<interval>`
- **THEN** the dispatcher SHALL emit exactly one `timer.tick.<interval>` for it

#### Scenario: No backfill after downtime

- **WHEN** the bus was down for longer than one interval
- **THEN** on resume it SHALL emit at most one tick for that interval, not one per missed
  period

### Requirement: CLI participation for unlinked handlers

The bus SHALL provide an `event-bus` CLI (`get`, `ack`, `fail`, `emit`, `query`, `reply`,
`drain`, `status`, `tail`, `list-pending`) so handlers written in bash, python, or
foreign binaries that cannot `import` the library can fully participate in pub/sub —
emit, query, reply, and ack/fail — making the unlinked path first-class rather than
second-class.

#### Scenario: Bash handler acks via CLI

- **WHEN** a bash handler completes work
- **THEN** it SHALL be able to call `event-bus ack <id>` (or `event-bus fail <id>
  --error ...`) to report the outcome authoritatively

### Requirement: Bus-mediated deploy interview

A deploy that hits a missing required value SHALL emit a query event and wait for any
responder to reply, replacing both terminal prompts and a fail-fast automation mode with
one protocol. The three query families SHALL be `config.required.<module>.<key>`,
`secret.required.<module>.<key>`, and `ensure.required.<provider>.<ensure-id>`. Multiple
responders (a built-in terminal responder gated on `process.stdin.isTTY`, the `celilo
events respond` CLI, an integration-test fixture, an AI subagent) MAY compete for each
query; the first reply wins and the deploy does not pick a preferred responder. There
SHALL be no fallback timeout — an unanswered query is observable via `celilo events
list-pending` and the operator fixes the responder setup, not a timeout.

#### Scenario: First responder wins

- **WHEN** a deploy emits `config.required.<module>.<key>` and more than one responder
  is attached
- **THEN** the first reply to land SHALL satisfy the query and the deploy SHALL resume

#### Scenario: Unanswered query hangs observably

- **WHEN** no responder answers a required-value query
- **THEN** the deploy SHALL wait indefinitely and the pending query SHALL be visible via
  `celilo events list-pending`

### Requirement: Out-of-band secret injection

Secret values SHALL NOT cross the bus. For a `secret.required` query the responder SHALL
write the value directly to the encrypted store via `celilo module secret set <module>
<key> <value>` and reply only `{ acknowledged: true }` with no value field; the deploy
then re-reads the secret from the store and continues. The same read-merge-write applies
to `ensure.required` events whose targets include secrets — the reply's `values` map
carries only non-secret targets plus `acknowledged: true`. The privacy guarantee (no
secret value appears in any event payload) SHALL be asserted in tests.

#### Scenario: Secret never in payload

- **WHEN** a responder answers a `secret.required` query
- **THEN** the injected value SHALL be written out-of-band to the encrypted store and the
  event payload SHALL NOT contain the secret value

### Requirement: Hybrid celilo adoption with bootstrap escape hatch

The bus SHALL be the primary event path for celilo: `celilo deploy <module>` emits
`deploy.requested.<module>`, the module's deploy handler is a subscriber, and the CLI
opens a transient watch on `deploy.{completed,failed}.<module>` and blocks until
completion — synchronous from the operator's view, bus-mediated underneath. A small set
of bootstrap commands SHALL remain in-process so there is always a way out when the bus
is broken: `celilo deploy event-bus` (the bus cannot subscribe to its own deploy),
`celilo events resume`, `celilo deploy --no-bus <module>`, and `celilo events repair`.

#### Scenario: Deploy is bus-mediated but synchronous

- **WHEN** an operator runs `celilo deploy <module>`
- **THEN** the CLI SHALL emit `deploy.requested.<module>`, watch for
  `deploy.completed.<module>`/`deploy.failed.<module>`, and block until the handler
  completes

#### Scenario: Bus self-deploy stays in-process

- **WHEN** the bus itself is deployed via `celilo deploy event-bus`
- **THEN** it SHALL run through an in-process bootstrap hook rather than a bus subscriber
