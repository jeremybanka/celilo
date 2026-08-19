# @celilo/mcp

## 0.5.1

### Patch Changes

- d8e82ef: Stop the MCP server accumulating ssh connections to the celilo API.

  The 60s tool-surface refresh fired unconditionally, so a poll that outran its
  interval (a healthy round trip is ~8s; a loaded server is slower) got a second
  ssh connection stacked on it, then a third — each holding an `api-serve`
  resident on the far end, which made the server slower still. 656 orphaned ssh
  clients accumulated on one machine and drove celilo-mgr into sshd MaxStartups
  throttling, locking the control plane out for ~30 minutes.

  Three guards: the refresh loop now runs one poll at a time; background reads
  (`commands --json`, `service list --json`) hang up after 30s instead of parking
  on a wedged server forever; and the process kills any ssh children it still
  holds when it exits, so a restart of the MCP server no longer abandons them.

  The server-side half — `celilo api-serve` outliving the SSH session that
  spawned it — is celilo#921 and is not addressed here.

## 0.5.0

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

- b4fe0e3: Run the `@celilo/mcp` suite with `--timeout 30000` instead of bun's 5s default,
  matching `@celilo/event-bus`. Its tests stand up an MCP client over a transport,
  which is milliseconds of work locally and comfortably over 5s on a loaded CI
  runner — producing timeouts that read as regressions in whatever PR happens to
  be open.
- ebcd994: `module remove` now stops and marks the module ERROR when its `on_uninstall` hook fails, instead of asking whether to continue.

  `on_uninstall` is what withdraws a module's cross-module state — port forwards, DNS records, web routes. If it fails, that state may still exist and there is no record of how much the hook managed before dying. Previously this asked "Continue removing the module anyway?" in a terminal and **silently continued** when not attached to one, so every scripted removal orphaned that state by default, and the module was deleted with no trace beyond a `module_operations` row.

  The module is now left in place, marked `ERROR` with the reason, so `module list` and `system doctor` show it. The way forward is deliberate: inspect what the hook left behind, clean it up, then re-run with `--force`, which now means "I have remediated this by hand; delete the record anyway" rather than "try again".

  **Breaking for automation that relied on the old silent-continue.** A script removing a module whose teardown fails will now fail rather than proceeding; add `--force` where orphaning is genuinely intended.

## 0.4.0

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

## 0.3.0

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

## 0.2.1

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

## 0.2.0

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
