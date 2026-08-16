# @celilo/event-bus

## 0.6.0

### Minor Changes

- be72866: fix(db): the celilo db client waits for a lock instead of dying on it (#798)

  `createDbClient` opened SQLite with no busy timeout and switched to WAL with no
  retry, so any command that ran while a deploy still held the database failed
  outright: `SQLITE_BUSY_RECOVERY: database is locked`. Seen in the wild as
  `module show-config` dying immediately after a `module deploy` finished.

  `@celilo/event-bus` had already measured and solved this race. Its
  `ensureWalMode` moves to `@celilo/event-bus/wal` (new subpath export) so the
  CLI uses that one copy rather than a second, subtly different version — the
  retry matters because `busy_timeout` does **not** cover a `journal_mode`
  transition.

## 0.5.0

### Minor Changes

- d4e6434: Add a `timer.tick.1m` interval and a `reassert_dhcp_dns` hook, so a dns_internal
  provider can hold the DHCP-advertised resolver against a router that regenerates it.

  An Axon Q1000K recomputes `Device.DHCPv4.Server.Pool.1.DNSServers` from its own
  upstream resolver list roughly every 15 minutes, and again on any config commit,
  replacing the resolver technitium set with `<router-ip>,<ISP resolver>`. The
  original write succeeds and reads back correct, so nothing on the celilo side
  noticed: only clients renewing a lease later were handed the wrong resolver, and
  which clients those were came down to timing. Measured on the live fleet in
  celilo#739.

  `TIMER_INTERVALS` gains `1m`. Ticks are only emitted for intervals with a
  matching subscriber, so this is inert until something opts in, and the
  dispatcher's 1s poll is well inside the resolution it needs. One minute rather
  than the existing 5m or 15m because the tick interval IS the worst-case window
  in which a renewing client can pick up a bad resolver and keep it for a full
  lease.

  `reassert_dhcp_dns` joins the hook contract registry, the Zod manifest schema
  and the exported JSON Schema. It takes no framework-injected inputs: the hook
  derives the address it wants from its own config and reads the device before
  writing, so an undrifted minute costs one query and no mutation. That restraint
  is load-bearing rather than merely polite, because on this hardware a config
  commit is itself a recompute trigger, so an unconditional writer would provoke
  the drift it exists to repair.

### Patch Changes

- e95a08b: Bound the memory a backup upload needs, so large modules can be backed up at all

  The S3 storage provider read the whole encrypted artifact into one Buffer before
  handing it to PutObject. That was fine when this provider only carried system
  envelopes of a few MB, and it stopped being fine when module backups started
  using it: forgejo's envelope reached 1.87 GB, and on a 3784 MB management server
  the OOM killer took it every hour for a day while the `on_backup` hook itself
  reported success. Uploads now go through multipart, so peak resident bytes is
  16 MB per part times a queue depth of 4 — 64 MB measured, constant, whatever the
  artifact weighs.

  Three things that let that run for a day unnoticed are fixed with it:

  - A handler killed by a signal was reported as `handler exited with code 137`.
    It now says it was killed by SIGKILL and that the OOM killer is the usual
    sender, which is the difference between a day of diagnosis and a minute of it.
  - Due-ness was measured only from the last SUCCESSFUL backup, so a module that
    could not succeed was due at every hourly tick forever — a _daily_ module was
    retried 24 times a day. After three consecutive failures the interval is now
    measured from the last attempt instead. Staleness alerting is unaffected: it
    still measures from the last success, so backing off does not go quiet.
  - `celilo backup list` showed a tidy column of `✗ 0 B` rows that reads as a
    working hourly cadence. It now states, per module, when that module's data was
    last actually captured, and how many attempts have failed since.

## 0.4.0

### Minor Changes

- f25be78: Surface failed/abandoned bus deliveries, and make doctor's count a real count (celilo#623)

  `celilo events list-failed [--subscriber NAME] [--limit N]` lists what failed,
  who it was for, and why — subscriber, event type, attempts, finish time, error —
  alongside a true `total` and a per-subscriber breakdown. `failedDeliveries` had
  exactly one caller (the doctor) and no operator surface at all.

  `bus.failedDeliveryTotals()` is a real COUNT. Doctor reported
  `failedDeliveries({ limit: 50 }).length`, which saturates at the limit: it
  printed a literal `50` on celilo-mgr that meant "at least 50" and read as an
  exact count. The line now says `total`, dates the newest failure, and labels the
  sample as one example rather than the whole story.

  `serializeError` no longer stringifies an error-shaped object into
  `{"message":"[object Object]"}`; `describeError` unwraps the rows already stored
  that way, which live for the 90-day failed-delivery retention.

## 0.3.0

### Minor Changes

- 778528e: Park an unanswerable interview instead of consuming it (#609).

  A command blocked on a question its client cannot decide no longer has that
  question answered out from under it. The `{error}` bus reply from #607 is gone:
  the query stays unanswered, the command parks, and anyone who _can_ decide —
  `celilo events reply <id>` from another shell, an automated policy — can still
  answer it.

  - `api-serve` keeps a parked child alive past its ssh session in a session
    registry, buffering output produced while no client is attached.
  - New protocol messages `blocked` and `attach`, plus `cancel` (deliberate
    abandon) finished from its deferred stub.
  - MCP tool calls return `{blocked, sessionId, eventId, question}` rather than
    hanging; `celilo_session_attach` collects the outcome.
  - `celilo events list-unanswered` makes a parked question observable — nothing
    could see one before, since `events list-pending` reads subscriber
    deliveries, not interview queries.
  - Parked-forever is bounded: sessions carry a TTL and an owning principal. On
    expiry the reaper answers `abandoned` — distinct from _declined_ and from
    _unanswered_ — releases the child and any module-operation lock, and retains
    the record.

## 0.2.0

### Minor Changes

- f7177a3: Only one event-bus dispatcher may run per bus, and a duplicate is now visible.

  celilo-mgr ran two `celilo events run` processes against one bus for 40 days without
  anything preventing, detecting, or reporting it. Four changes:

  - A dispatcher refuses to start while another dispatcher's process is alive. Exclusion
    lives in the dispatcher rather than the systemd unit because the orphan was outside
    the unit's cgroup entirely — no `KillMode`/`Restart` setting could have reached it.
  - The heartbeat row is keyed per process (`host:pid`), not per host. Two dispatchers
    used to overwrite one row, so pid/started_at/version reported whichever wrote last
    and the doctor's code-currency check (ISS-0121) read a coin flip.
  - `health()` (`celilo events status`, `celilo system doctor`) reports live dispatchers
    and their pids, with a `duplicate_dispatcher` status.
  - Timer ticks are claimed with a conditional upsert before emission. The previous
    read-then-emit-then-write let two dispatchers emit the same tick as two distinct
    events, which per-delivery claiming cannot deduplicate.

  Also fixes the claim transaction, which was DEFERRED despite a comment claiming
  IMMEDIATE: it took a read lock and upgraded to a write lock, the one path
  `busy_timeout` does not retry, so every overlapping claim threw SQLITE_BUSY.

### Patch Changes

- 5cf6821: Lint and typecheck every directory that ships code, not just the two apps
  (celilo#582).

  CI's biome and tsc gates named `apps/celilo` and `apps/wellspring` by hand, so
  `packages/*` — the code that runs on the fleet — was never inspected by either.
  This clears the ~290 lint violations and 17 type errors that accumulated there
  and adds a whole-repo gate so the next one fails its own PR.

  Behaviour changes worth naming:

  - `@celilo/capabilities` test files were never typechecked at all (`tsconfig`
    lacked `bun-types`, so every `bun:test` import was an unresolved module). They
    are now.
  - `@celilo/capabilities` `caddyfile.test.ts` matched on `[^]*?` — a negated
    _empty_ character class, which matches anything — now `[\s\S]*?`.
  - `@celilo/event-bus` `subscribe()` throws if the row it just wrote cannot be
    read back, instead of returning a non-null-asserted value.
  - `@celilo/cli`'s module-types generator emits `Record<string, never>` for a
    module with no config surface (`= {}` means "any non-nullish value", the
    opposite), and no longer emits trailing whitespace that made a formatter run
    turn `celilo module types check` red.

  Everything else is formatting and lint-rule compliance.

## 0.1.10

### Patch Changes

- c8142dc: Make `applySchema` safe for concurrent openers of a brand-new database (#552).

  Two independent races fired when two processes opened the same fresh bus db,
  which reddened unrelated PRs at random and went green on re-run:

  1. **Seed race.** The code read `schema_version` and inserted when it found no
     row. Both processes saw none, both inserted, and the loser died with
     `UNIQUE constraint failed: schema_version.version`. Now seeds with
     `INSERT OR IGNORE` and verifies afterwards, so the version check covers the
     seeded and pre-existing cases identically instead of branching on which
     happened.

  2. **WAL race.** Converting a rollback-journal db to WAL takes an exclusive
     lock, so the second opener got `SQLITE_BUSY` from
     `PRAGMA journal_mode = WAL`. Now reads the current mode first, skips the
     write when it is already `wal`, and retries the conversion with a bounded
     backoff — treating "another process converted it" as success.

  Note for anyone revisiting this: moving `PRAGMA busy_timeout` above the
  `journal_mode` line looks like the fix and is a no-op. `busy_timeout` does not
  apply to journal_mode transitions — measured at 2000ms, the conversion still
  throws.

  Both races are first-creation-only. A live bus db already exists and is already
  WAL, so this was a test-isolation and CI-reliability defect rather than a fleet
  risk.

## 0.1.9

### Patch Changes

- b6cd442: Fix the registry-poll CD job never running on the management host.

  The dispatcher spawns a subprocess handler as `<handler> <event_id>`, so
  celilo-mgmt's `handler: celilo module upgrade` arrived as `celilo module upgrade
<event_id>` — the event id landed in the optional module-name slot and every
  15m tick died with "Module not found: 5517". `celilo module upgrade` now takes
  an explicit `--poll` flag (the subscription uses it) so the CD poll is immune to
  the appended argument.

  Also: a failed handler's delivery now records the stdout tail when stderr is
  empty. The celilo CLI reports errors on stdout, so failures were being stored as
  a bare "handler exited with code 1" with no cause — which is why a handler
  failing identically every 15m looked like one that never ran.

  `auto_upgrade` / `upgrade_policy` are operator config only
  (`celilo module config set <module> auto_upgrade true`). The manifest-default
  branches read keys that the `.strict()` manifest schema can never accept, so
  they were dead code and are gone.
