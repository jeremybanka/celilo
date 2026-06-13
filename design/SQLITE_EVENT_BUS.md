# SQLite Event Bus

## Context

The celilo capability system handles RPC well — a module asks `dns_registrar.registerHost(...)`, gets a typed result back. What it doesn't handle is *reactive flows*: "when module X finishes deploying, run the smoke test on lunacycle"; "when a new netapp lands in the registry, fan out a re-test to every module that depends on it"; "when a health check fails, page someone."

Today these flows have to be wired into the deploy command itself or run as external cron jobs. That works, but it pushes inter-module coupling into operator-managed scaffolding — and as the number of reactive use cases grows, so does the ad-hoc plumbing.

What's wanted:
- A persistent event log: emitters write events, the events outlive the emitter's process.
- Subscribers that aren't long-running processes. A module declares "when this event fires, run my handler script" and walks away — the dispatcher wakes the handler per event, the handler runs to completion and exits.
- Replayable + acked delivery: a crashed handler doesn't lose the event; a handler that succeeded once doesn't run again.
- No new operational dependency. SQLite is already the system of record everywhere in this stack; reuse it.

The library is intentionally *not celilo-specific*. The pattern (SQLite-backed pub/sub, handler-as-subprocess) is broadly useful for any single-host system. We publish it as `@celilo/event-bus` and celilo consumes it like any other dep.

## Topology

Single host. The whole homelab runs on one server today, and this design assumes that. Concretely:

- **The bus is a sqlite file on disk.** No broker process, no listening port, no service to deploy. By celilo convention the file lives at `<celilo data dir>/events.db`, kept separate from the celilo system db (`celilo.db`) so the library has its own schema + migrations and stays standalone — you can drop `@celilo/event-bus` into any single-host project and add a few tables to a new sqlite file without disturbing your app's existing storage.
- **The dispatcher is one daemon process** (or a cron tick of `bus.drainOnce()`). It's the only thing that mutates `deliveries.status` or spawns handler subprocesses. There is no "broker node" to assign to a zone — there's a sqlite file, plus one daemon that's allowed to claim work from it. Multiple emitters and watchers can attach to the same db file concurrently because sqlite handles the locking; only delivery dispatch is serialized.
- **Anything on the host can attach** by opening that file path: the celilo CLI, deploy hooks, AI subagents, autoresponder daemons, ad-hoc scripts. They all see the same events table and use the same `events emit / events get / events ack` CLI surface.

For multi-host distribution this design isn't the answer — reach for a real broker (NATS, RabbitMQ). The whole point of the SQLite-backed approach is to skip operating one.

## Approach

A SQLite database with four tables: `events`, `subscribers`, `deliveries`, `dispatcher_heartbeat`. A small TypeScript library that exposes `emit`, `subscribe`, `watch`, `query`, and `dispatch` as primitives. A dispatcher loop (run as a daemon OR as a cron tick) drains pending deliveries by spawning the subscriber's handler command — or, for in-process subscribers, calling a registered callback. Handlers ack via the bus itself (linked handlers) or via a CLI / exit code (unlinked handlers).

### The three roles

The doc previously conflated "long-running module" with "subscriber that needs an event loop." Splitting them:

- **Emitter.** Anything that calls `bus.emit(...)`. Can be one-shot (a script that fires and exits) or long-running (a daemon that watches caddy logs and emits `cert.rotated`, `tls.handshake.failed`). The bus doesn't care which.
- **Subscriber.** A *rule* in the `subscribers` table: name, pattern, handler. Just a row. Doesn't run anywhere by itself.
- **Handler.** What runs when a delivery fires. Default shape is a subprocess (`bun /path/handler.ts <event_id>`). With the in-process subscribe API, it's a callback in a process that's already running.

The caddy log monitor is an emitter daemon: long-running, but only because *it tails logs*. It doesn't need the bus's subscribe API at all — it just emits. Subscriber-as-daemon (a process that wants callbacks instead of subprocess fan-out) is a separate, optional thing that's also supported.

A subscriber row looks the same regardless of whether the handler runs as a subprocess or in-process. The `handler` column is a shell command in the subprocess case; for in-process subscribers the column is a *symbolic* handler name (e.g. `inproc:lunacycle.smoke`) that a running process registers a callback against via `bus.onEvent(name, fn)`. The dispatcher prefers an in-process callback when one is registered for the row's name and falls back to spawning the shell command when not.

```sql
-- Subprocess subscriber (the default shape)
INSERT INTO subscribers (name, pattern, handler, max_attempts, timeout_ms, registered_at, registered_by) VALUES (
  'lunacycle.smoke-after-deploy',
  'deploy.completed.lunacycle',
  'bun /opt/celilo/modules/lunacycle/scripts/smoke-handler.ts',
  3,
  120000,
  unixepoch() * 1000,
  'celilo:install:lunacycle@1.4.0'
);

-- In-process subscriber (same row shape; symbolic handler)
INSERT INTO subscribers (name, pattern, handler, max_attempts, timeout_ms, registered_at, registered_by) VALUES (
  'caddy.cert-rotation',
  'cert.rotated',
  'inproc:caddy.cert-rotation',
  1,
  30000,
  unixepoch() * 1000,
  'caddy-daemon:pid=8421'
);
```

When the caddy daemon starts up it calls `bus.onEvent('caddy.cert-rotation', async (event) => { ... })`; that registers an in-memory callback table keyed by row name. The dispatcher consults that table before spawning. If the daemon dies, the row stays — re-registering on next startup just rebinds the callback. There's no "subscribe" / "unsubscribe" dance for the lifetime of an in-process listener; the row outlives the process intentionally so that durable subscriptions don't drop on a restart.

### Schema

```sql
CREATE TABLE events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  type         TEXT NOT NULL,            -- e.g. 'deploy.completed.lunacycle'
  payload      TEXT,                     -- JSON, opaque to the bus
  emitted_at   INTEGER NOT NULL,         -- unix ms
  emitted_by   TEXT,                     -- optional, for audit
  dedup_key    TEXT,                     -- optional, for idempotent emit
  reply_to     TEXT,                     -- optional, used by query/reply (see below)
  reply_for    INTEGER REFERENCES events(id)  -- optional, set on reply events
);
CREATE INDEX events_type_idx ON events(type);
CREATE UNIQUE INDEX events_dedup_idx ON events(dedup_key) WHERE dedup_key IS NOT NULL;
CREATE INDEX events_reply_for_idx ON events(reply_for) WHERE reply_for IS NOT NULL;

CREATE TABLE subscribers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,     -- e.g. 'lunacycle.smoke-after-deploy'
  pattern      TEXT NOT NULL,            -- glob: 'deploy.completed.*' or exact match
  handler      TEXT NOT NULL,            -- shell command, e.g. 'bun /opt/lunacycle/handler.ts'
  max_attempts INTEGER NOT NULL DEFAULT 3,
  timeout_ms   INTEGER NOT NULL DEFAULT 60000,
  registered_at INTEGER NOT NULL,
  registered_by TEXT
);

CREATE TABLE deliveries (
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  subscriber_id INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  status        TEXT NOT NULL,           -- pending | running | succeeded | failed | abandoned
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,                -- unix ms; null when status != pending
  started_at    INTEGER,                  -- when current attempt began
  finished_at   INTEGER,                  -- when current attempt ended
  last_error    TEXT,                     -- JSON or string from failure path
  PRIMARY KEY (event_id, subscriber_id)
);
CREATE INDEX deliveries_pending_idx ON deliveries(next_attempt_at) WHERE status = 'pending';
CREATE INDEX deliveries_running_idx ON deliveries(started_at) WHERE status = 'running';

CREATE TABLE dispatcher_heartbeat (
  dispatcher_id   TEXT PRIMARY KEY,        -- usually hostname, single row in single-dispatcher v1
  last_heartbeat  INTEGER NOT NULL,        -- unix ms
  started_at      INTEGER NOT NULL,        -- when the current process came up
  pid             INTEGER NOT NULL,
  version         TEXT                     -- bus library version
);
```

`deliveries` is the work queue. `events` is the immutable log. `subscribers` is the rules table. `dispatcher_heartbeat` lets us detect crashes loudly. Four small tables, no fancy joins.

**SQL choice.** The bus library uses bun's built-in sqlite driver directly (`db.run(sql, params)`, `db.prepare(sql)`, `db.query<...>(...)`) rather than an ORM. Reasons: the queries are short, parameter-bound, and don't need composition; an ORM would add a peer dependency that every consumer of the bus inherits; and the SQL is the documentation — readers can match what they see in the schema to the queries that touch it. Consumers of the bus (like celilo, which uses drizzle for its own tables) can layer drizzle, kysely, or raw queries over the events/subscribers/deliveries tables themselves — the bus owns the *write* path; reads from those tables for diagnostics or analytics are fair game from any ORM. If a consumer wants typed reads, the bus's `recentEvents` / `pendingDeliveries` / `failedDeliveries` helpers return parsed objects shaped per `src/types.ts`.

A typical query the dispatcher runs to claim work:

```ts
// Claim up to N pending deliveries whose backoff has expired, atomic.
this.db.run(`
  UPDATE deliveries
     SET status = 'running',
         started_at = ?,
         attempts = attempts + 1
   WHERE rowid IN (
     SELECT rowid FROM deliveries
      WHERE status = 'pending'
        AND next_attempt_at <= ?
      ORDER BY next_attempt_at ASC
      LIMIT ?
   )
`, [now, now, concurrency]);
```

Pre-filtering subscribers for a freshly-emitted event uses a single SQL `LIKE` against the pre-compiled like-pattern (with `ESCAPE '\'` so snake_case event names containing `_` don't accidentally match — see "Pattern matching" below):

```ts
this.db
  .query<SubscriberRow, [string]>(
    `SELECT id, pattern, like_pattern, segment_count
       FROM subscribers
      WHERE ? LIKE like_pattern ESCAPE '\\'`,
  )
  .all(event.type);
// Then a JS-side regex match enforces single-segment glob semantics
// (LIKE's % is greedy; the bus's * is one segment).
```

### Event registry — typed event names and payloads

Single source of truth, declared once per project. Both emit-side and subscribe-side import from this.

```ts
// events.ts
import { defineEvents } from '@celilo/event-bus';
import { z } from 'zod';

export const events = defineEvents({
  'deploy.requested.lunacycle':    z.object({ version: z.string() }),
  'deploy.completed.lunacycle':    z.object({ version: z.string(), duration_ms: z.number() }),
  'deploy.failed.lunacycle':       z.object({ version: z.string(), error: z.string() }),
  'deploy.completed.authentik':    z.object({ version: z.string() }),
  'cert.rotated':                  z.object({ domain: z.string() }),
  'health-check.failed':           z.object({ module: z.string(), reason: z.string() }),
});

export type Events = typeof events;
```

`defineEvents` returns a typed registry. `bus.emit` checks both the type name (must be a key) and the payload (must match the schema) at compile time AND runtime. `bus.subscribe`, `bus.watch`, and `bus.query` accept patterns over the registered names — `deploy.completed.*` typechecks, `deploy.completd.lunacycle` doesn't.

Type-checking patterns against literal-union event names takes a recursive conditional type, but it's a one-shot library author cost.

### API surface

```ts
import { openBus, defineHandler } from '@celilo/event-bus';
import { events } from './events.ts';

const bus = openBus({ dbPath: '/var/lib/celilo/events.db', events });

// EMIT ------------------------------------------------------------
await bus.emit('deploy.completed.lunacycle', {
  version: '1.2.0',
  duration_ms: 84000,
});

// Idempotent emit: same dedup_key only fires once.
await bus.emit('cert.rotated', { domain: 'foo.com' }, {
  dedupKey: 'cert.rotated.foo.com.2026-05-01',
});

// PERSISTENT SUBSCRIBE (a row in the subscribers table) -----------
// Idempotent: re-registering with the same name updates the row.
await bus.subscribe({
  name: 'lunacycle.smoke-after-deploy',
  pattern: 'deploy.completed.lunacycle',
  handler: 'bun /opt/lunacycle/scripts/smoke-handler.ts',
  maxAttempts: 3,
  timeoutMs: 120_000,
});

// Called by `celilo module remove` — handlers don't unsubscribe themselves.
await bus.unsubscribe('lunacycle.smoke-after-deploy');

// TRANSIENT WATCH (in-process, no row written) --------------------
// For CLIs that want live progress for the duration of a single invocation.
const watch = bus.watch('deploy.*.lunacycle', (event) => {
  ui.update(event);
});
// ... later, or on process exit
watch.close();

// IN-PROCESS SUBSCRIBER (linked daemon, persistent row) -----------
// For modules that want a long-running callback instead of a subprocess.
// Same `subscribers` row as above, but dispatched in-process to this callback.
bus.onEvent('lunacycle.smoke-after-deploy', async (event) => {
  await runSmoke(event);
});

// QUERY / REPLY ---------------------------------------------------
// Built on top of pub/sub: emits a query event, awaits reply events
// keyed by reply_for. Returns when timeout expires or expected count met.
const replies = await bus.query('domain.handler', { domain: 'foo.com' }, {
  timeoutMs: 5000,
  expect: 'first',  // or 'all'
});

// Subscriber-side: declare a query handler that returns a reply payload.
await bus.subscribeQuery({
  name: 'caddy.domain-handler',
  pattern: 'domain.handler',
  handler: 'bun /opt/caddy/who-handles.ts',
});

// DISPATCH --------------------------------------------------------
// One-shot drain — process all currently pending deliveries, return when queue empty.
// Useful as a cron tick: `* * * * * celilo events drain`.
await bus.drainOnce();

// Long-running dispatcher loop. Wakes on schedule, processes pending
// deliveries up to `concurrency` at a time, sleeps. This is the daemon shape.
bus.runDispatcher({ pollIntervalMs: 1000, concurrency: 4 });

// HEALTH ----------------------------------------------------------
// `status: 'healthy'` is the happy path. 'recovering' = startup detected
// stuck `running` rows from a prior crash and reset them. 'stuck' = pending
// rows have been pending past their backoff for too long (dispatcher dead?).
const health = await bus.health();

// QUERIES (CLI / debugging) ---------------------------------------
const recent = await bus.recentEvents({ limit: 50 });
const pending = await bus.pendingDeliveries({ subscriber: 'lunacycle.smoke-after-deploy' });
const failed = await bus.failedDeliveries();
```

### Handler-side: `defineHandler` for the linked path

Direct `process.argv[2]` parsing is a bad API. Linked handlers use `defineHandler`, which gets you typed payloads, automatic ack/fail, and structured error reporting:

```ts
// smoke-handler.ts
import { defineHandler } from '@celilo/event-bus';
import { events } from '../events.ts';

export default defineHandler(events, 'deploy.completed.lunacycle', async (event) => {
  // event.type and event.payload are fully typed against the registry.
  await runSmokeTest(event.payload.version);
  // Return value (or thrown error) is sent to the dispatcher via the bus,
  // not via stdout/exit codes.
});
```

Under the covers, `defineHandler` opens a bus connection, fetches the event by id, validates it against the registry's schema, calls the user function, and emits `_internal.delivery.succeeded` or `_internal.delivery.failed { error: <serialized> }`. The dispatcher subscribes to its own internal events to update the deliveries table. Exit code 0 is a fallback: if `defineHandler` couldn't even reach the bus to ack, the dispatcher falls back to exit-code interpretation.

### Handler-side: CLI for the unlinked path

Handlers written in bash, python, foreign binaries — anything that can't `import`. They use the `event-bus` CLI:

```bash
#!/bin/bash
# Invoked as: ./reload-caddy.sh <event_id>
EVENT_JSON=$(event-bus get "$1")
DOMAIN=$(jq -r .payload.domain <<< "$EVENT_JSON")

if reload-caddy "$DOMAIN"; then
  event-bus ack "$1"
else
  event-bus fail "$1" --error "caddy reload failed for $DOMAIN"
fi
```

CLI surface: `event-bus get|ack|fail|emit|query|reply <args>`. Same contract as the linked path, just through stdout/argv. Exit codes are the fallback fallback: if a handler exits 0 without calling `ack`, it's treated as a successful ack; non-zero without `fail` is treated as a failure with stderr captured.

This means the unlinked path isn't second-class. Bash scripts can emit, query, reply — full participation in pub/sub.

### Dispatcher: subprocess-per-event with bounded concurrency

A subscriber is a row, not a process. The dispatcher (a single process — the daemon, or a cron-invoked drain) does:

1. Find pending deliveries whose `next_attempt_at <= now()`. Claim up to `concurrency` of them in one `BEGIN IMMEDIATE` transaction with an UPDATE-RETURNING pattern.
2. For each, mark `running`, set `started_at`, increment `attempts`.
3. Spawn the handler subprocess: `<handler> <event_id>`. Pass `EVENT_TYPE` and `EVENT_ID` via env. *Don't* pass the full payload via env — handlers fetch via `bus.getEvent(id)` so that large payloads don't bloat process tables and so the dispatcher doesn't have to keep them in memory.
4. Wait for completion. The completion signal is one of:
   - **Linked handler:** `_internal.delivery.succeeded` or `_internal.delivery.failed` event arrives via the bus. Authoritative.
   - **Unlinked handler:** explicit `event-bus ack <id>` or `event-bus fail <id>`. Authoritative.
   - **Fallback:** subprocess exits without an explicit ack/fail. Code 0 → success, non-zero → failure, stderr tail captured.
   - **Timeout:** subprocess still alive past `timeout_ms`. Kill it; treat as failure.
5. On success: mark `succeeded`, set `finished_at`. On failure: if `attempts < max_attempts`, mark `pending` again with exponential-backoff `next_attempt_at`. Otherwise mark `abandoned`.

**Concurrency.** Default `concurrency: 4`. Slow handlers (e.g. a 60s smoke test) shouldn't block unrelated subscribers (e.g. a fast cert-rotation handler). Tail-latency stacking under a serial dispatcher is the real cost; logs interleaving is the real DX cost. Mitigate the DX cost with a `[delivery=42]` prefix on every dispatcher-emitted log line. Set `concurrency: 1` in config when debugging a specific handler in isolation.

**Single dispatcher.** v1 is one dispatcher process per bus. Multi-dispatcher across hosts adds claim-lease complexity that's not worth paying before there's load.

### Why subprocess-per-event over an in-process subscriber pool (default)

Two real wins:

1. **Crash isolation.** A handler that segfaults, hangs, or eats all memory takes down only its own subprocess. The dispatcher keeps draining other deliveries. Critical for celilo: a handler that fires `terraform apply` or pumps GB through curl would be terrible to host in-process.
2. **No required runtime contract.** The handler can be a bun script, a python script, a bash one-liner, a binary. Modules don't have to link against the bus library — the CLI gives them everything they need.

The cost: spawn overhead (~50–80ms for a bun cold start). Acceptable when events fire seconds-to-minutes apart, prohibitive at >100/sec. For high-throughput cases, use `bus.onEvent(...)` — same `subscribers` row, dispatched in-process to a callback. Both modes coexist; `onEvent` registers a callback for an existing row's name and the dispatcher prefers it over spawning when registered.

### Pattern matching

Glob with `*` segments, matching on dot-delimited type strings:

- `deploy.completed.*` matches `deploy.completed.lunacycle`, `deploy.completed.authentik`
- `*.failed` matches `deploy.failed`, `health-check.failed`
- `**` for "any number of segments" if needed
- Exact match (no `*`) is just an exact-match comparison

Implementation: compile pattern to a SQL `LIKE` expression at subscribe time and store both. Indexable on `events.type`. The pattern compiler also produces a JS regex that's the authoritative match (the SQL `LIKE` is a *superset* — a pre-filter — and the regex is the precise check).

**Snake_case escape.** `_` is a SQL `LIKE` wildcard ("any single char"), and module + ensure names use snake_case by manifest convention (`secret.required.lunacycle.admin_password`, `ensure.required.namecheap.managed_domain`). The compiler escapes `_`, `%`, and `\` in literal segments using `\` as the ESCAPE character; the dispatcher's lookup query appends `ESCAPE '\'` so SQLite treats those characters as literal. Without this, a subscriber on `secret.required.lunacycle.admin_password` would also match `secret.required.lunacycle.adminXpassword`. The SQL pre-filter would over-match; the JS regex would catch it on the second pass; you'd just pay an extra row of false-positive work per emit. Escaping is cleaner.

### Delivery semantics — the two crash races

**At-least-once.** Successful handlers complete once and won't be retried; failed handlers retry up to `max_attempts` with exponential backoff. Handlers MUST be idempotent (same constraint cron jobs already have).

There are two distinct crash races. Splitting them out because they look similar but behave differently:

**Race 1: handler crashes.** Dispatcher writes `status='running'`, spawns the handler, the handler segfaults. Dispatcher's `wait()` returns with exit code 139. Dispatcher writes `status='failed'` (or `pending` with backoff). **No race** — the dispatcher is the only thing watching the subprocess and it sees the exit code immediately. Clean.

**Race 2: dispatcher crashes.** Dispatcher writes `status='running'`, spawns the handler, then the *dispatcher's* host process is OOM-killed. The handler subprocess might still be alive (orphaned, reparented to init) or might have died with its parent. Either way, no one is watching for its exit code. The row is stuck at `running` forever — until the next dispatcher startup detects the stale heartbeat and runs the recovery sweep.

The narrow race within Race 2: the original handler subprocess is still alive *and finishes successfully*, but the new dispatcher (after recovery) has already reset the row to `pending` and is about to spawn a second copy. Now two handlers run for the same event. Idempotency is the contract that makes this safe.

### Crash detection and health: loud, not silent

The dispatcher writes a heartbeat every poll tick:

```ts
// Inside runDispatcher's loop, before claiming work:
db.exec(`
  INSERT OR REPLACE INTO dispatcher_heartbeat
    (dispatcher_id, last_heartbeat, started_at, pid, version)
  VALUES (?, ?, ?, ?, ?)
`, [hostname, now, processStartedAt, process.pid, BUS_VERSION]);
```

On dispatcher startup, the recovery check:

1. Read `dispatcher_heartbeat`.
2. If `now() - last_heartbeat > 3 × pollIntervalMs` (or any value greater than the expected gap), the prior dispatcher crashed.
3. Find all `running` rows with `started_at < now() - timeout_ms × 2`. Reset them to `pending`. Log loudly with the count and event ids.
4. Emit `_internal.dispatcher.recovered_from_crash { stuck_count, last_heartbeat_age_ms }`. An admin alert subscriber listens for this and pages.

`bus.health()` returns:

```ts
{
  status: 'healthy' | 'recovering' | 'stuck' | 'no_dispatcher',
  last_heartbeat_age_ms: number | null,
  stuck_running_count: number,
  oldest_pending_age_ms: number | null,
}
```

CLIs surface this. `celilo events status` runs `bus.health()` and exits non-zero if anything is wrong.

**Halt-on-recovery mode.** Optional: if startup detects a recovery, refuse to start automatically and require `celilo events resume` to acknowledge. Default *off* (auto-recover loudly), opt-in *on* for paranoid environments. The point is a crash is never silent: either auto-recover with loud logs and an alert event, or halt and require operator acknowledgment.

### Query / reply

Built on top of pub/sub. Every `bus.query` emits an event with a `reply_to` UUID. Handlers reply by emitting events tagged with `reply_for = <original_event_id>`. The querier opens a transient watch on `reply_for = <id>` events and resolves when the timeout expires or the expected count is met.

```ts
// Querier side
const replies = await bus.query('domain.handler', { domain: 'foo.com' }, {
  timeoutMs: 5000,
  expect: 'first',  // or 'all', or { count: 3 }
});
// replies: BusEvent[] (typed by the response schema declared alongside the request schema)

// Responder side — registered as a normal subscriber
await bus.subscribeQuery({
  name: 'caddy.domain-handler',
  pattern: 'domain.handler',
  handler: 'bun /opt/caddy/who-handles.ts',
});

// Inside the responder
import { defineQueryHandler } from '@celilo/event-bus';
export default defineQueryHandler(events, 'domain.handler', async (event) => {
  if (caddyHandles(event.payload.domain)) {
    return { ok: true, module: 'caddy', cert_expires: certExpiry(event.payload.domain) };
  }
  return null; // don't reply
});
```

The event registry declares response schemas alongside request schemas (`defineEvents` with a `replies?: zodSchema` per type). Multiple responders are allowed; `expect: 'all'` aggregates them; `expect: 'first'` resolves on the first non-null. Timeouts are explicit — no infinite wait.

### Retention / cleanup

Two knobs:

- `events_retention_days` — how long to keep emitted events after all their deliveries reach a terminal state. Default 30. Old events roll off via a background sweep.
- `failed_retention_days` — how long to keep `abandoned` deliveries (separate so post-mortems can find old failures). Default 90.

Both run as part of the dispatcher's idle loop. Replies events are tied to their parent query event's retention.

## Celilo integration: hybrid adoption

The bus is the *primary* event path. A small set of bootstrap commands stay in-process so we always have a way out when the bus is broken.

### What goes through the bus

- `celilo deploy <module>` emits `deploy.requested.<module>`. The module's deploy handler is a subscriber. The CLI opens a transient `bus.watch('deploy.{completed,failed}.<module>')` and blocks until completion. Same UX (synchronous from the operator's POV), different mechanism underneath.
- Health checks, smoke tests, post-deploy verification — subscribers to lifecycle events.
- All inter-module RPC that doesn't need to be synchronous capability-style.
- Module-installed subscriptions: `celilo module import <module>` calls `bus.subscribe()` for each entry in the module manifest's `subscriptions:` field, scoped under `<module-id>.<sub-name>`. `celilo module remove <module>` calls `bus.unsubscribe()` for that module's subs.

### What stays in-process (bootstrap escape hatch)

A short list, called out in the CLI as `--no-bus` / emergency operations:

- `celilo deploy event-bus` — the bus deploys itself. Chicken-and-egg: a subscriber to `deploy.requested.event-bus` would need the bus running to receive its own deploy. This stays an in-process hook.
- `celilo events resume` — acknowledges a crash recovery in halt-on-recovery mode. Must work without the dispatcher.
- `celilo deploy --no-bus <module>` — emergency redeploy when the bus itself is sick. Documented as "use only when `bus.health()` reports `stuck` or `no_dispatcher`."
- `celilo events repair` — runs the recovery sweep manually; resets stuck `running` rows. For when even auto-recovery isn't behaving.

That's roughly five in-process commands. Everything else is bus-mediated.

### Migration cost

Existing module hooks (`on_install`, `on_update`, `health_check`, etc.) become subscribers. Mechanical port: the manifest grows a `subscriptions:` block, hook scripts grow a `defineHandler` wrapper, the in-process hook executor goes away (except for the bootstrap path). Worth doing module-by-module rather than as a flag day.

### Manifest example

```yaml
# manifest.yml
subscriptions:
  - name: smoke-after-deploy
    pattern: deploy.completed.$self
    handler: bun celilo/scripts/smoke-handler.ts
    timeout_ms: 120000
  - name: handle-deploy-request
    pattern: deploy.requested.$self
    handler: bun celilo/scripts/deploy-handler.ts
    max_attempts: 1
    timeout_ms: 600000
```

`$self` substitutes the module id. The deploy handler is itself a subscriber; the CLI's `celilo deploy <module>` is "emit the request, watch for completion."

## AI tooling as a first-class bus participant

This was originally a "Claude tool wrapper for cele2e" footnote. After actually building the bus and using it, it deserves more space — *AI agents as bus participants* turn out to be one of the bus's biggest payoffs, not just a nice-to-have.

There are two distinct shapes for AI involvement, both of which we now use:

### Shape 1 — AI as a tool wrapper (output → events)

The original concern: streaming subprocess output destroys an agent's context and RAM. `cele2e run deploy` emits megabytes of ANSI-decorated progress that have to be ignored by background-run + tail-only patterns. The pattern works but is fragile and discipline-dependent.

Fix: bus-aware celilo / cele2e emit *lifecycle events* and write streaming output to a log file. The AI's tool wrapper (one per long-running operation) does:

1. Spawn the operation with `--run-id <id>`; output goes to a log file, not stdout.
2. `bus.query('<op>.completed.<id>', ..., { timeoutMs: 0 })` blocks until the completion event lands.
3. Return a small structured payload — typically `{ status, passed, failed, duration_ms }` — not megabytes of ANSI.
4. If the agent needs the log, it asks explicitly via `cele2e log <runId>` — opt-in, not default.

This generalizes to any long-running celilo operation (`module deploy`, `module status`, `e2e run`). The agent side is a small wrapper script per tool (~50 lines); the heavy lift was getting cele2e + celilo to emit lifecycle events.

### Shape 2 — AI as a *responder* (input → events)

This shape didn't exist when the doc was first written and turns out to matter just as much as Shape 1.

Operator flows often need an agent to *answer questions the system asks*, not just *summarize work the system does*. Concrete example: `celilo module deploy lunacycle` discovers the manifest needs a `domain` it doesn't have. Pre-bus, the deploy prompted at the terminal via clack — which works for a human at a TTY but is unreachable for an automation context. The escape hatch was a `--no-interactive` flag that turned prompts into hard failures, with the operator expected to pre-stage every value before running.

That's two unrelated UX modes ("human at terminal" / "fail fast in automation") and no clean way for a third party — an AI assistant, an admin UI, an autoresponder daemon — to participate.

Bus-mediated interview replaces both. When a deploy hits a missing value, it emits a *query* event and waits for any responder to reply:

- `config.required.<module>.<key>` — non-secret variable, payload describes the type/options/description.
- `secret.required.<module>.<key>` — secret value request. The reply NEVER carries the value; the responder writes it to the encrypted store out-of-band via `celilo module secret set` and replies `{ acknowledged: true }`. (See "Out-of-band secret injection" below.)
- `ensure.required.<provider>.<ensure-id>` — cross-module config flow (e.g. namecheap needs a new domain + DDNS password before caddy can use it).

Multiple responders compete for each query — the deploy doesn't pick a "preferred" responder; whichever reply lands first wins. Configured responders today:

| Responder | When | How it gets values |
|-----------|------|---------------------|
| **Built-in terminal-responder** | Runs inside `module deploy` whenever `process.stdin.isTTY` | Prompts via `@clack/prompts`. The same UX as before. |
| **`celilo events respond` CLI** | Operator runs it from a second shell (or in tmux next to the deploy) | Same clack prompts, just decoupled from the deploy process. |
| **Bus-responder test fixture** | Integration tests that drive a CLI subprocess | Pre-baked config/secret/ensure values map; replies programmatically. Lets tests replace `--no-interactive` with a real bus round-trip. |
| **`celilo-config-responder` AI subagent** | Operator is doing setup *with* an AI assistant | Reads the conversation context (what the user said the values should be, what they already typed), watches the bus, replies on the agent's behalf. |

The deploy waits indefinitely if no one replies. There's no fallback timeout — the design is that an unanswered query is observable via `celilo events list-pending`, and the operator fixes the responder setup, not the timeout value. Different responders have wildly different latencies (terminal: minutes; AI agent: seconds; autoresponder: ms); a timeout that's right for one is wrong for another.

### How an AI agent registers as a listener — the official recipe

Operators are likely to do setup with AI assistance, so this needs a documented entry point rather than living in tribal knowledge. There are two registration shapes depending on how durable you want the listener to be.

**Transient (one-deploy) listener** — what the `celilo-config-responder` subagent uses. The agent runs as a normal subprocess of the AI harness (Claude Code, Codex, whatever); it doesn't go through `bus.subscribe` at all. Instead it calls `bus.watch(pattern, callback)` against the bus db file directly:

```ts
// Inside the AI agent's tool — typically a one-shot script the
// agent invokes to "watch the bus for the next deploy and answer
// from these values."
import { openBus } from '@celilo/event-bus';

const bus = openBus({ dbPath: process.env.EVENT_BUS_DB });

bus.watch('config.required.*.*', async (event) => {
  if (event.replyFor !== null) return; // skip reply events
  const { module, key } = event.payload;
  const value = lookupFromConversationContext(module, key);
  if (value === undefined) return; // let another responder win
  bus.emitRaw(`${event.type}.reply`, { value }, {
    replyFor: event.id,
    emittedBy: 'claude:celilo-config-responder',
  });
});

// ... similar bus.watch for secret.required.*.* and ensure.required.*.*
```

`bus.watch` is in-memory + cross-process polling; no row written to the `subscribers` table. When the agent's subprocess exits, the watch closes cleanly and there's nothing to garbage-collect. `emittedBy` should identify the agent so the operator can correlate which responder won which race in `celilo events tail`.

For the secret-required path, the agent must NOT include the value in the reply — it calls `celilo module secret set <module> <key> <value>` (or its programmatic equivalent) to write to the encrypted store, then replies `{ acknowledged: true }`. The bus log is persistent; storing decrypted secrets in event payloads would defeat the existing encryption story.

**Durable listener** — for an autoresponder daemon or a long-lived AI assistant that should always be ready to answer. Same as any other persistent subscriber: write a row to the `subscribers` table via `bus.subscribe()`, registered with a name like `claude:home-assistant-responder`. The dispatcher fires on each match. Can be subprocess-shaped (handler is a CLI command that wraps the agent) or in-process (the agent process registers a callback via `bus.onEvent(name, fn)`).

### Out-of-band secret injection

Secrets don't cross the bus — period. The interaction is:

1. **Deploy emits** `secret.required.<m>.<k>` with type/required/description but no value field.
2. **Responder receives** the event and decides it can answer.
3. **Responder injects** the value via `celilo module secret set <m> <k> <value>` against the encrypted store. (Programmatic responders inside the deploy process can call the underlying helpers directly; subprocess responders shell out.)
4. **Responder replies** with `{ acknowledged: true }` — no value field.
5. **Deploy resumes**, re-reads the secret from the store, continues.

Same pattern for `ensure.required` events with secret-target inputs: the responder does the read-merge-write of the JSON-encoded secret object out-of-band; the reply's `values` map only carries non-secret targets and adds `acknowledged: true` to indicate that secrets were touched.

This trades one extra round-trip for keeping secret values out of every event log, retention sweep, debug dump, and cross-host export. The privacy guarantee is checked in the test layer: the bus-responder test fixture asserts `JSON.stringify(payload).not.toContain(secretValue)` after every `secret.required` interaction.

### Why this matters more than it first looked

Before bus-mediated interview, an AI assistant helping with celilo setup had to drive the celilo CLI's TUI directly — trying to detect which prompt was active, type the right value into stdin, recover from terminal control sequences. AI agents are *bad* at TUI driving (no reliable screen-scrape, no consistent input replay, brittle to ANSI). With bus-mediated interview, the agent doesn't drive the TUI at all; it's a peer of the CLI's terminal-responder, racing for the same query events through a structured event stream.

The agent gets a clean API (`bus.watch` + `bus.emitRaw(reply)`) and the user gets to interleave human typing with AI assistance — first responder wins, no mode switch.

## Files to create

In `infra/packages/event-bus/`:

| File | Purpose |
|------|---------|
| `src/index.ts` | Public API (`openBus`, `Bus` interface, `defineHandler`, `defineQueryHandler`, `defineEvents`) |
| `src/schema.ts` | SQLite schema + migrations |
| `src/registry.ts` | `defineEvents`, type-level glob matching against the registry |
| `src/emit.ts` | `emit()`, dedup logic, query helper |
| `src/subscribe.ts` | `subscribe()`, `unsubscribe()`, `watch()`, `onEvent()`, pattern compilation |
| `src/dispatcher.ts` | `drainOnce()`, `runDispatcher()`, retry/backoff, concurrency claim |
| `src/handler.ts` | `defineHandler`, `defineQueryHandler` — wraps user functions, ack/fail via bus |
| `src/health.ts` | Heartbeat, recovery sweep, `bus.health()` |
| `src/sweeper.ts` | Stale-running cleanup, retention purge |
| `src/types.ts` | `BusEvent`, `Subscriber`, `Delivery` types |
| `bin/event-bus` | CLI: `event-bus get|ack|fail|emit|query|reply|drain|status|tail|list-pending` |
| `tests/*.test.ts` | Unit + integration tests (with in-memory sqlite) |
| `README.md` | Usage docs |

Celilo integration (separate, in the infra repo):

- `infra/apps/celilo/src/manifest/`: extend manifest schema with `subscriptions:` field.
- `infra/apps/celilo/src/hooks/executor.ts`: route hooks through bus subscriptions instead of in-process execution (except for the bootstrap hooks).
- `infra/apps/celilo/src/cli/`: `deploy` command emits + watches; `events` subcommand for `status|tail|drain|emergency-deploy|resume|repair`.
- `infra/packages/cli-display/`: `[delivery=NN]` log prefixing helpers.

## Open questions

1. **Prometheus / metrics export.** Should the bus ship a `event-bus exporter` binary that scrapes `deliveries` and exposes `/metrics`? Useful for celilo deploy duration gauges. Defer; can be added without changing the core.
2. **Reply-event retention vs query timeout.** If a query times out at 5s but the reply lands at 6s, do we keep or drop the orphan reply? Lean toward keep (in case retention sweep is the only cleanup needed) but it's worth a test.
3. **Cross-module subscription naming.** `<module-id>.<sub-name>` works in-tree, but if a third party publishes a module called `lunacycle` independently, we have collision. Probably solved by the same convention as npm scopes: `@<scope>/<module-id>.<sub-name>`. Not v1.
4. **Per-subscriber concurrency cap.** Global `concurrency: 4` is fine for most cases, but a single subscriber spawning 4 concurrent handlers could be wrong for stateful handlers. Add a `concurrency: 1` field on the subscriber row when needed.

## Verification

1. Unit tests against an in-memory SQLite database: emit / subscribe / dispatch / retry / dedup / pattern matching / query-reply / heartbeat all in isolation.
2. Type-test: a misspelled event name is a compile error; a subscribe pattern that can't possibly match anything in the registry is a compile error.
3. Integration test: spawn the dispatcher in a child process, emit events from the parent, assert each subscriber's handler runs once with the right typed payload.
4. Crash test (Race 1): handler that calls `process.exit(137)` mid-run; verify the delivery is retried up to `max_attempts` then `abandoned` with the stderr tail captured.
5. Crash test (Race 2): start dispatcher, emit, kill -9 the dispatcher mid-handler, restart dispatcher, verify recovery sweep runs, the row gets reset, retry happens, and `_internal.dispatcher.recovered_from_crash` fires.
6. Concurrency test: emit 100 events across 10 subscribers with `concurrency: 4`, verify all 1000 deliveries complete exactly once (no duplicates, no losses), tail-latency is bounded by max-handler-duration not sum-of-handler-durations.
7. Query/reply test: emit a query with 3 responders, assert `expect: 'all'` returns 3 replies and `expect: 'first'` returns 1.
8. Operator smoke test in celilo: declare a `subscriptions:` block in a test module, deploy, emit a matching event manually via the CLI, verify the handler ran.
9. Bootstrap test: with the bus DB removed, `celilo deploy event-bus` works (in-process bootstrap path).

## Status (what's built, what isn't)

This doc started as a forward-looking design. Substantial portions are now implemented; recording the delta so reviewers know which paragraphs are aspirational vs shipped:

**Shipped:**
- The library — `@celilo/event-bus` v0.1.4. `emit`, `subscribe`, `watch`, `onEvent`, `query`, `drainOnce`, `runDispatcher`, `health`. Typed registry via `defineEvents`. Pattern compiler with snake_case-aware ESCAPE handling.
- The schema — all four tables, all the indexes, heartbeat + recovery sweep + retention.
- The two crash races — both detected, both have tests.
- Subprocess + in-process subscriber dispatch — same `subscribers` row shape, dispatcher prefers in-process callback when registered.
- Query/reply with cross-process polling (sqlite has no LISTEN/NOTIFY).
- The bus-mediated *interactive deploy interview* — the third event family (`config.required.*`, `secret.required.*`, `ensure.required.*`) for replacing terminal prompts with bus-driven Q&A. Includes the built-in terminal-responder, `celilo events respond` CLI, the bus-responder integration-test fixture, and the AI-agent registration recipe.
- Out-of-band secret injection (4-step flow). Privacy guarantee asserted in tests.
- Celilo integration — `celilo events {status,tail,list-pending,drain,run,emit,ack,fail,respond,...}`. Smoke checks ported to `deploy.completed.lunacycle` subscribers. `--no-interactive` flag dropped (the bus-mediated interview replaces both its modes).

**Not yet built (as of this writing):**
- Manifest `subscriptions:` block — the per-module declarative subscribe/unsubscribe at `module install`/`module remove`. Today's subscribers are wired up programmatically.
- `bus.subscribeQuery` / `defineQueryHandler` — query/reply works via raw `bus.query` + `bus.emitRaw`, but the typed wrappers haven't landed yet.
- Multi-host. Single-host is the explicit v1 scope; if we ever need multi-host this whole design changes.

**Surprises worth flagging for future readers:**
- *No timeouts on the deploy-interview path.* The original draft suggested a fallback-after-N-seconds for query/reply; in practice we removed it for the interview events because terminal-responders run minutes, autoresponders run ms, and any timeout that's right for one is wrong for the other. A deploy that hangs is observable via `celilo events list-pending`; that's the right semantics when no responder exists.
- *Watch dedup is per-watch.* Both the in-process `fireWatches` path and the cross-process polling path can deliver the same event id; each `WatchEntry` owns a `seenIds` set to dedupe. Without this, a single emit-and-poll cycle could fire the same handler twice.
- *AI-agent participation is the headline payoff.* The doc started with this as a small wrapper-tool concept; in practice the responder pattern (Shape 2 above) is where the bus pays for itself — it lets AI assistants help with operator setup without driving a TUI.

## Timer events (the bus's scheduler surface)

Added 2026-06-12 (designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md): the
running dispatcher doubles as celilo's only scheduler. Each loop tick it
calls `emitDueTimerTicks` (`src/timer.ts`), which emits
`timer.tick.<interval>` for a fixed menu of intervals — `5m`, `15m`,
`1h`, `1d` — when BOTH (a) at least one subscriber pattern matches the
type and (b) the interval has elapsed since the last emission, tracked
in the `timer_state` table (NOT the retention-swept events table).
Missed ticks are never backfilled: a bus that was down for a day emits
one `timer.tick.15m` on resume, not 96. Payload:
`{ interval, scheduled_at }`.

Consumers are ordinary manifest `subscriptions:` — namecheap's
`refresh_registrations` hook (re-assert all DDNS registrations) is the
first; timer-driven backups are filed as ISS-0093. The menu is
deliberately fixed: arbitrary per-subscriber intervals would mean
parsing periods out of the subscriber table.

Because everything event-driven now assumes a standing dispatcher, the
celilo-mgmt module installs + enables a supervised `celilo events run`
unit (`celilo events install-daemon --system`; systemd unit on Linux, a
root LaunchDaemon on macOS) and both its on_install and health_check
hooks fail loudly when `bus.health()` reports `no_dispatcher`
(ISS-0086).

## Recommendation

Build the bus as `@celilo/event-bus` in `infra/packages/event-bus/`. Surface is what's described above: emit, persistent-subscribe + transient-watch + linked-onEvent, defineHandler/defineQueryHandler, query/reply, typed event registry, heartbeat-driven health, default concurrency 4, retention sweep.

Wire it into celilo with the hybrid model: bus is primary, ~5 in-process bootstrap commands. Migrate one module's hooks at a time; lunacycle's production smoke (from `lunacycle/designs/PRODUCTION_SMOKE_TEST.md`) is the natural first consumer — instead of a deploy-gating health_check hook, it becomes a `deploy.completed.lunacycle` subscriber.

Once celilo is bus-driven, port `cele2e` to emit lifecycle events and add the bus-mediated interactive interview surface (`config.required.*`, `secret.required.*`, `ensure.required.*`) so AI agents and the terminal can both answer queries through the same protocol. Document the agent-as-listener registration recipe under `~/.claude/agents/celilo-config-responder.md` (or equivalent for other harnesses) so operators doing setup with an AI assistant have a documented entry point rather than tribal knowledge.

If the bus pulls its weight after a few months, lift it to its own repo and rename. Until then, monorepo proximity makes iteration cheap.
