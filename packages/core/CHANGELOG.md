# @celilo/core

## 0.9.0

### Minor Changes

- e7d0ee4: Release ingress-IP reservations when a module is removed, and add `celilo ipam ip edit`.

  `ensureIngressIps` reserved an `internal`-subnet address at generate time and
  nothing released it at removal, so every install/remove cycle permanently burned
  one address from the static range — silently (celilo#892). `deallocateForModule`
  now releases them, in BOTH reason formats: the current
  `ingress:<module>:<variable>` and the pre-celilo#879 `dns-ingress:<module>` that
  existing installations still hold. A reinstall after a remove now reuses the same
  address instead of walking forward.

  `celilo ipam ip edit <ip> --reason <reason> [--zone <zone>]` changes an
  exclusion's reason in place. The include-then-exclude alternative drops the row
  for a moment and can race an allocation into the address it was holding.

## 0.8.1

### Patch Changes

- 46f0111: `@celilo/core` gets a `test` script and its first tests, guarding the
  interview/stdin invariant behind celilo#606.

  The package had no `test` script, so `bun run --filter '@celilo/*' test` silently
  skipped it — the only `@celilo/*` package that was skipped, while holding the
  SSH/NDJSON remote client, the wire protocol, and the command registry the MCP
  builds its entire tool surface from. Nothing in that package has ever been
  tested by CI.

  The tests assert the property celilo#606 turns on: a raised interview must never
  read the process stdin that carries JSON-RPC. That includes a subprocess proof —
  JSON piped into a child that raises an interview must still be readable
  afterwards — because "nothing consumed stdin" is not observable from inside the
  same process. Reintroducing the pre-#607 prompt turns both gates red.

## 0.8.0

### Minor Changes

- 1c1be3b: Add `celilo firewall interface list [<hostname>]` — how celilo classifies each
  interface on a firewall (zone, external, or unaccounted for), and what the next
  converge will do about anything it cannot attribute. Read-only: it classifies
  from recorded state and never touches the box, so it is safe to run against a
  firewall whose converge is refusing.

## 0.7.0

### Minor Changes

- 6bf715e: Add `celilo module pause` / `celilo module unpause`, so a capability provider can be replaced without uninstalling its consumers.

  Pausing takes a module out of celilo's control plane without uninstalling it: it stops receiving dispatched events and timer-driven hooks, its health checks stop running, and its alerts are suppressed. Configuration, secrets, IPAM/VMID allocations and zone placement are preserved untouched, and `on_uninstall` does not run.

  **Pausing does not stop the module.** The data plane keeps serving by default, because capability consumption is deploy-time — every consumer calls `firewall`/`dhcp_server` from `on_install` and nothing calls it while merely serving traffic. Pausing `caddy` to swap the _firewall_ must not take every website down. `--stop-infra` is the opt-in for operators who do want the box off.

  **`unpause` redeploys.** That redeploy is the mechanism, not an implementation detail: it re-resolves the module's capabilities against whatever providers are present, which is how a consumer rebinds after its provider was replaced, and how provider-local state (port forwards, DHCP-handed-out DNS) is recreated from the consumers that own it. A failed unpause leaves the module paused rather than live and mis-bound.

  `module pause --cascade` / `unpause --cascade` compute the affected set from the existing dependency graph and act in dependency-safe order — consumers first when pausing, providers first when unpausing. `--dry-run` prints the ordered plan. Cascade confirmation is an event-bus interview question, so the operation is drivable headlessly; `--yes` satisfies it.

  **Two behaviour changes to `module remove`:**

  - A **paused** module no longer counts as a dependent, which is what unblocks removing a provider. Sound rather than a loosening, because unpause cannot return the module to service without a redeploy.
  - The dependency guard now counts a module as a dependent if it declares the capability under **`requires` or `optional`**, matching what the dependency graph already meant. This makes some removals stricter than before: `technitium` consumes `dhcp_server` under `optional:` and was previously invisible to the guard, so removing its provider silently orphaned its DHCP-handed-out DNS. Refusal messages now name each blocking module and which of the two declarations makes it one.

  Paused modules are deliberately conspicuous, because a pause suppresses the alerting that would otherwise report the module as down: `module list` and `celilo status` show `PAUSED` with its age and reason, `system doctor` reports a failure for **any** paused module whatever its age, and every management-API response carries a warning naming the paused modules while anything is paused — including on commands unrelated to them.

  **Rolling back while modules are paused will silently un-quiesce them.** An older CLI has no `unpause`, does not recognise `state = 'PAUSED'`, and does not consult the pause when dispatching. Unpause everything before downgrading `@celilo/cli`.

  Note that `apt upgrade` does not apply database migrations; the additive `paused_at` / `pause_reason` migration must be applied on the management server before use.

### Patch Changes

- eb0dcbd: Remove `@clack/prompts` and separate stdout from stderr (celilo#699).

  Its prompting role was already obsolete — interactive decisions belong on the
  event-bus interview, and `headless-drivable.test.ts` already forbade command
  files from importing it. What remained was decoration that cost us:

  - It wrote to **stdout**, so diagnostics and results shared a stream.
    `src/test-utils/cli.ts` said so twice, in a comment, and concatenated both
    streams to cope.
  - Its `│  ` line prefix made `line.startsWith('<module-id> ')` over
    `celilo module list` match nothing — read in celilo#695 as a MISSING MODULE
    rather than as a parse failure, at the cost of a full e2e run.
  - It read keypresses off a non-TTY stdin, so it either hung
    (`commands/module-remove.ts` carried a workaround) or took the next newline
    as a submit at the default, indistinguishable from a human's answer.

  `@celilo/cli-display` gains the replacement: `text`/`password`/`confirm`/
  `select`/`multiselect` prompts (raw-mode, cursor movement, submit-time
  validation, per-keystroke tokenization so a paste can't be swallowed),
  `intro`/`outro`/`note`/`cancel`/`log.*` message chrome, and colour now gated on
  `NO_COLOR` → `FORCE_COLOR` → `stderr.isTTY` instead of being emitted
  unconditionally.

  The contract is now: **stdout carries the command's result, verbatim; stderr
  carries everything else.** A prompt on a non-TTY raises `PromptUnavailableError`
  immediately rather than hanging or guessing.

  Behaviour change worth naming: `celilo module remove` no longer has a separate
  non-TTY branch that continued past an `on_uninstall` hook failure without
  asking. It now asks the same way on a TTY or not — over the bus interview, which
  a headless responder can answer and which fails fast when none is listening.
  Automation that wants the old behaviour passes `--force`.

  Gates: `packages/e2e/tests/no-clack-imports.test.ts` fails on any reintroduced
  import or dependency tree-wide, and `apps/celilo/src/cli/stdout-is-undecorated.test.ts`
  asserts `module list` parses with a plain `startsWith`, that stdout carries no
  box-drawing or ANSI, and that a failing command's diagnostic stays off stdout.

- Updated dependencies [eb0dcbd]
  - @celilo/cli-display@0.2.0

## 0.6.0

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

## 0.5.0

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

## 0.4.0

### Minor Changes

- b94ecf4: An unanswered interview question can no longer become a silent "no"

  Driven over the MCP, `celilo module update` skipped a breaking module update and
  reported it as "operator declined" — nobody had been asked. The remote client's
  default renderer prompts with clack, which reads keypresses off stdin whether or
  not stdin is a terminal; on the MCP's JSON-RPC stdin the next newline submitted
  the prompt at its `defaultValue`, and a fabricated answer is indistinguishable
  from a considered one.

  - The default renderer now refuses to prompt without a TTY, and answers
    `{ error }` instead. The server fails the waiting command with that message
    rather than resolving the question to its default.
  - The wire `interview` message carries the question's `scope`/`key`, and
    `module update` reports an unanswered breaking update as unanswered — exiting
    non-zero — never as declined.
  - MCP tools that mutate take an `answers` input keyed `<scope>.<key>`, so an
    agent driving a rollout answers its own questions; an unstaged question aborts
    the call naming the key to supply.

- 50072e0: An upgrade now restarts the dispatcher, and a migration can be interrogated (celilo#604).

  Landing 0.18.0 on celilo-mgr found three gaps that share one shape: the upgrade path could install new code but not make it run, and could not prove it had.

  - `celilo events restart-daemon [--system]` — new. Cycles the dispatcher through its supervisor and verifies on the **bus** that a new process is live reporting the installed `@celilo/event-bus` version. It stops any live dispatcher the supervisor does not own first: an orphan (PPID 1) is invisible to `systemctl restart`, and the one-dispatcher-per-bus guard then crash-loops the unit while the old code keeps serving — with `systemctl` returning 0 into exactly that state.
    System scope goes through `sudo`, and `celilo-bootstrap` ships a scoped grant (`/etc/sudoers.d/celilo-events-restart`) for exactly those two `systemctl` invocations — the unit is root-owned and celilo runs unprivileged, so without it every upgrade would take the honest-but-useless "dispatcher still on old code" branch forever.
  - `celilo apt-upgrade` now restarts the dispatcher after migrating, so it leaves the fleet running the code it just installed. A failure at that step fails the command and names which steps did complete. Previously celilo-mgr ran event-bus v0.1.8 for nine days after apt installed v0.2.0.
  - `celilo system migrate --status` — new. Reports applied count, the latest applied migration **by name**, and pending ones by name. It opens the DB read-only on purpose: `getDb()` auto-migrates on open, so a status routed through it would repair the state it claims to report.
  - `celilo system doctor`'s schema check now also fails on an unapplied journal migration, and its summary names tables **and** columns. The check was already column-aware; the summary said "all 35 schema tables present", which reads as though columns went unchecked — and sent a rollout to `sqlite3` over SSH to confirm a column migration the doctor had in fact verified.

  Both new surfaces get MCP tools automatically (`celilo_events_restart_daemon`, `celilo_system_migrate` with `status`), so an MCP-driven rollout no longer needs an SSH exception.

## 0.3.2

### Patch Changes

- 163e6aa: Sweep abandoned module-operation rows, and read repeated abandonment as a symptom (#581)

  An operation whose process dies without recording an outcome left an
  `in_progress` row behind forever — 85 of them on celilo-mgr, the oldest 62 days
  old, burying the one thing `celilo module operations list` exists to show.

  - `celilo-operations-sweep`, an ordinary bus subscriber on `timer.tick.1h`,
    runs the existing `celilo module operations clear` hourly. No new scheduler.
  - `celilo module operations list` now shows only what holds the lock;
    abandoned rows are summarised, and `--abandoned` lists them.
  - New `abandoned_operations` audit category: ≥3 abandonments of the same
    (module, operation) within 7 days is a `drift` finding — the fingerprint of an
    operation being killed mid-flight rather than stale bookkeeping. Schedulable
    as a `builtin_check` monitor.

- Updated dependencies [5cf6821]
  - @celilo/cli-display@0.1.10

## 0.3.1

### Patch Changes

- 9308e38: Add `celilo storage set-path <storage-id> <new-path>` to relocate a local backup
  destination.

  The command inspects the current archive directory and moves its contents to the
  new location. If that directory is missing or unreadable — the celilo-mgr case in
  #566, where a macOS path came across in a database restored onto a Linux host —
  it says so and completes the path change rather than failing or pretending files
  were moved. `--no-migrate` changes the path without touching archives.

  Relocating always re-verifies against the new path. Underneath, any credential
  change now clears the destination's verification stamp, so a `✓ Verified` can no
  longer describe a destination it was never measured against.

## 0.3.0

### Minor Changes

- f48c3bf: Add `celilo module journal <id>` — a read-only diagnostic that tails any deployed
  module's runtime daemon journal on its host, with no SSH.

  The decisive evidence in #501 was a `Received sync sent message` line in
  `journalctl -u signal-cli`, proving the transport had a message celilo never saw.
  It was reachable only by shelling into the box, so the contradiction between "the
  daemon got it" and "celilo has nothing" could not be established through celilo at
  all. Every module can hide that same class of evidence, so the surface is general
  rather than signal-specific.

  Read-only is structural, not a promise: the only remote command it can emit is a
  `journalctl` read, so it cannot reconfigure a transport, send a message, or consume
  inbound messages the collection path is waiting for. It is classified a read verb,
  so it routes on the MCP read-only principal and is usable non-interactively.

  A host celilo cannot read reports as UNREADABLE rather than as an empty journal —
  the same distinction the inbound poller now makes.

## 0.2.0

### Minor Changes

- b768111: Stop a wedged module operation from blocking backups forever, and alert when backups stop happening

  A `module deploy` suspended with Ctrl-Z on a lost terminal held the module-operation
  lock for 20 days and silently blocked every backup on the fleet. `kill(pid, 0)` — the
  old liveness test — reports a STOPPED process as alive, so the row never aged out.

  - `checkInFlight()` now releases a row that is gone, stopped/zombie (`isPidRunnable`,
    via `ps -o state=`), or older than a 2h TTL. The TTL is not redundancy: pids are
    recycled, so an old row eventually names an unrelated healthy process and no
    liveness check can tell the difference.
  - New `celilo module operations [list|clear] [--all]` to see and release the lock.
    The refusal message used to say "wait for it to complete", which for a suspended
    process could never come true, and no command existed to inspect the table.
  - The `backups` freshness check is now schedulable as a `builtin_check` monitor
    (`celilo monitor add backups --interval 1h`). It already existed and nothing ever
    ran it, which is why a fleet with no working backups produced no signal for weeks.
  - An unset `backup.schedule` now means `daily` rather than `manual`. Treating "the
    author didn't say" as "never check" is what let modules go months without a backup
    in silence. Opting out now takes an explicit `schedule: manual`.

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

- 60fe695: Run backups on the schedule modules already declare.

  `backup.schedule` in a manifest was decorative: nothing acted on it, so a module
  declaring `daily` was backed up only when a human typed `celilo module backup`.
  Adds `celilo backup sweep`, registered as an ordinary event-bus subscriber on
  `timer.tick.1h` — the same mechanism the alerting sweep uses, so it inherits the
  dispatcher's restart-survival, retry, and dedup rather than introducing a
  scheduler.

  The sweep arms itself: any module declaring an `on_backup` hook registers the
  subscriber on install or update. An explicit `schedule: manual` is never
  auto-backed-up; an undeclared schedule is not treated as manual. A run skipped
  because another module operation held the in-flight lock is recorded as skipped
  and retried on the next tick, never as a failure.
