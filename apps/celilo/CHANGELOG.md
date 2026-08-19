# @celilo/cli

## 1.4.0

### Minor Changes

- 70d5568: Add `list_peers` and `reconcile_peers` to `HOOK_NAMES`, with their contract and
  manifest-schema entries. Additive: two new optional hook names modules may
  declare. Unblocks celilo#929 (report what a tunnel actually carries) and
  celilo#934 (converge it on a timer).

### Patch Changes

- 240bc65: Every debt entry in the module-business barrier baseline now names the issue tracking its removal (celilo#937-#945), so a red gate points at owned work rather than at a document section.
- Updated dependencies [09ed204]
- Updated dependencies [70d5568]
- Updated dependencies [02b602c]
  - @celilo/capabilities@2.2.0

## 1.3.0

### Minor Changes

- 764b558: Base-module aspects now reach systems created after their provider deployed (celilo#902)

  A base-module aspect fanned out to every applicable system that existed at the moment the
  providing module deployed, and to nothing afterwards. A system provisioned later was never
  enumerated, never asked to run the role, and never reported as missing it. For
  `knot-unbound-internal`'s `dns-client-config` that meant every module deployed after the
  internal resolver kept its boot-time `/etc/resolv.conf` and could not resolve any
  fleet-internal name — silently, with a green deploy on top. `technitium` carried the same
  shape.

  - `reconcileAspectsForSystems` applies every approved aspect covering a new system's zone,
    called from the deploy between the SSH wait and Ansible (so a module's playbook and
    `on_install` see a correctly configured host) and from `machine add`.
  - Eligibility is `applicable_zones` plus operator approval. An aspect's `triggers` list is
    deliberately not consulted, so no manifest changes and no re-approval are needed, and
    correct convergence is not opt-in per module.
  - An inbound aspect failure fails the deploy that created the system — deliberately the
    opposite of a provider-side fan-out, which still converges forward. Nothing is rolled
    back; re-running the deploy converges on the same system.
  - `celilo module pause <provider>` skips its aspect, the escape hatch for a wedged one.
  - New `celilo system doctor --deep [--fix]` verifies aspect coverage by evaluating each
    role against its entitled hosts in Ansible check mode, reporting applied / missing / not
    measurable. No new tables and no migration: the entitled set is derived from the code
    that performs the fan-out, and coverage is measured on the host rather than read from a
    stored claim.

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

### Patch Changes

- 77a56d4: `celilo module secret get` is now documented in `celilo module --help` and
  offered by tab completion. The command already existed and worked; it was simply
  undiscoverable, which is why a module shipped asking an operator to invent a
  password that celilo could have generated and handed back.

  The module-authoring MCP server's rule list now states the same thing to anyone
  building a module: celilo generates secrets, a human never invents one. Declare
  `generate:` and read the value back with `module secret get`; reserve
  `secret set` for a credential somebody else issued or one that must match
  something off-fleet.

- Updated dependencies [e7d0ee4]
  - @celilo/core@0.9.0

## 1.2.0

### Minor Changes

- d8eb6db: Health-check failure artifacts now reach the operator.

  `HookContext.screenshotDir` already existed and the executor already
  collected from it, but the scheduled health path — the one that runs
  unattended every fifteen minutes, and the one nobody is watching — dropped
  `HookResult`'s artifacts on the floor. The on-demand paths (`module
run-hook`, deploy) surfaced them; that one did not, so artifacts were
  discarded exactly when re-running the check by hand was least possible.

  Three changes:

  - The executor collects EVERY file a hook wrote to its per-run directory,
    not just the newest `.png`. A screenshot without the page content and the
    observed requests is the least useful third of a post-mortem. `HookResult`
    carries `artifactPaths: string[]`; `screenshotPath` is deleted rather than
    deprecated, so the compiler enumerated its three call sites, which now
    share one renderer instead of three copies of the same concatenation.
  - `HealthCheckResult` carries them, including on the hook-failed branch,
    where they matter most: the hook died, so there are no named checks to
    explain why. They are appended to each failing item's `details`, which is
    the field that actually reaches an alert — collecting them and stopping
    short of that would have accomplished nothing.
  - Retention by AGE (24 hours) plus a per-module size ceiling, pruned on
    write. NOT by run count: for a persistent failure the first artifact set
    carries the original cause and later ones repeat it, so a count rule keeps
    the least informative sets and discards the useful one — at a 15-minute
    cadence, within about an hour of the incident starting.

  Also fixes a directory leak introduced with per-run artifact directories:
  the directory was created before the capability pre-flight's early return,
  which is not inside the `try/finally` that reclaims it, so every such run
  left an empty directory behind forever. It is now created once all early
  returns are behind it.

- 22526f6: `celilo system audit` gains a `browser_pin` category: a guardrail comparing
  each module's bundled `playwright-core` against the browser celilo
  provisioned.

  It compares REVISIONS, not version strings. The revision is what actually
  has to match a build, and each `playwright-core` states its own in the
  `browsers.json` inside the package — which is where 1193 and 1223 came
  from. Reading it out of the bundle is what keeps this honest; a
  version→revision table would rot silently and be believed while it did.

  It warns and never blocks. Under the managed-browser-runtime design a
  consumer passes an explicit `executablePath`, so a client bump can no
  longer move the browser out from under it — the hard failure is gone. What
  remains is a client several minors from its browser's build driving it over
  a protocol the two were versioned together: real, unquantified, and not
  something to block a deploy on.

  It stays silent in the two cases that are normal rather than wrong: a host
  with no browser provisioned (installation is opt-in, and `system doctor` is
  where an absent browser is reported), and a module that bundles no browser
  client (almost every module). A check that fired in either case would put a
  permanent finding on every host in the fleet and train operators to ignore
  the audit.

  Adding a drift category does not create a monitor, so this is a `system
audit` finding rather than a page.

- b584a3e: Name the browser celilo provisions, and let an operator ask about it.

  `@celilo/capabilities` gains `resolveBrowser()`, which returns the
  management host's provisioned browser — its executable path, flavour,
  browser version, pinned client version and revision — or throws a
  `BrowserUnavailableError` carrying `reason: 'not_provisioned' | 'unusable'`
  and a message naming the fix. Consumers pass the path to their launcher
  explicitly, which bypasses Playwright's revision-keyed cache resolution, so
  bumping a consumer's client can no longer move the browser out from under
  it. `moduleArtifactDir()` resolves a module's per-run artifact directory
  from outside a hook, where there is no `HookContext` to read it from.

  `celilo system doctor` gains browser and font rows. Both are declared on
  every management host, whether or not the browser is installed — a
  not-provisioned browser is deliberately not a check failure, so the doctor
  row is the only place an operator finds out one is missing.

### Patch Changes

- 3b49b13: Add the module-business barrier recurrence gate (celilo#846 Phase 1).

  Four scans in `src/policy/no-module-business-in-core.test.ts` against a checked-in
  baseline seeded with the audit's open rows: tables must declare an `@owner`, core
  must not name new capabilities, service filenames must not carry a capability
  name, and provider-implementation literals must not spread. Every table in
  `db/schema.ts` now carries an `@owner` tag. No behavior change.

- Updated dependencies [d8eb6db]
- Updated dependencies [b584a3e]
  - @celilo/capabilities@2.1.0

## 1.1.0

### Minor Changes

- 9efffe2: Generalize the DNS-ingress IP allocation into an ingress-IP allocation any module can ask for (celilo#879).

  `ensureDnsIngressIp` matched one literal variable name, `dns_ingress_ip`, so the
  only module that could get a firewall-DNAT'd `internal`-subnet address was the
  internal resolver. It is now `ensureIngressIps` and opts in ANY infrastructure
  variable whose name ends in `ingress_ip`, which is what lets a dmz-resident
  private web ingress be reached from the LAN without opening a public port.

## 1.0.0

### Major Changes

- baf2c70: Providers clean up after a removed consumer (celilo#847, celilo#855)

  A capability is two-sided. The consumer asks, the provider mints something in
  its own world — a site block in caddy's Caddyfile, a DNAT rule in a ruleset, an
  OIDC client at authentik, a registered CI runner at forgejo — and `module
remove` only ever touched one side of it. The FK cascade made that worse rather
  than better: celilo's row disappeared, so the provider's next converge had no
  way to learn the thing had ever existed. The registry went quiet and the machine
  kept serving.

  Removal now dispatches a new `on_consumer_removed` hook to every provider of
  every capability the departing module declared, once per provider, and each
  withdraws what it minted. This replaces `services/web-route-cleanup.ts`, which
  did the same job for exactly one capability, called by name from core.

  A failed withdrawal never blocks the removal — the consumer goes and the failing
  PROVIDER is marked ERROR, naming the departing consumer. The hook is a full
  converge, so after a failure the provider's state is unknown rather than "one
  thing missed", and dispatch continues to every other provider.

  MAJOR, because withdrawal comes off the consumer-facing capability surface:

  - `FirewallCapability` loses `unexposeService` and `withdrawTrustedSource`
  - `PublicWebCapability` loses `unregister_routes`
  - `PrivateWebCapability` loses `unregisterRoutes`
  - `RegisterTrustedSourceRequest.subnet` becomes `subnets: string[]`
  - `IssueRunnerTokenRequest` gains a required `runnerName`
  - `PortForwardStore.add`/`remove` become `replace`; `TrustedSourceStore` likewise
  - `PortForward` gains `registeredBy`

  Withdrawal is the provider's job now, and that is stated as a type rather than
  as prose. A consumer gives state back by narrowing its own declaration:
  `exposeService` and `registerTrustedSource` state a consumer's COMPLETE set, so
  a port or subnet left out of a later call is withdrawn (celilo#855 — a module
  that exposed `:8080` and redeployed exposing `:9090` used to keep both, and
  nothing ever removed the first).

  `port_forwards` gains `registered_by`, IN the unique index rather than beside
  it: two consumers wanting the same forward are two rows, so one leaving cannot
  delete a rule the other still needs. Migration 0025 is additive — existing rows
  keep serving as unattributed and are adopted when their owner next re-declares
  the same target.

### Minor Changes

- cf1ed84: `private_web` has a provider: the `caddy-internal` module.

  The loader's `CAPABILITY_MODULE_MAP` gains a `private_web` entry pointing at
  `scripts/private-web-functions.ts`. Unlike its sibling `public_web`, which the
  framework implements against celilo's `web_routes` table, this capability is
  MODULE-provided and keeps its route table in the provider's own config — a
  private route in `web_routes` would be picked up and served by the PUBLIC caddy,
  which derives its served hostnames from every row (celilo#846).

### Patch Changes

- df52b5e: The four hand-maintained hook-name lists become one (celilo#821).

  `HOOK_NAMES` in `@celilo/capabilities` is now the only place a lifecycle hook
  name is written. `HookName` derives from it, celilo's copy re-exports it, the
  contract signature table is keyed by it, and the manifest schema's `hooks` block
  declares `satisfies Record<HookName, …>` — so adding a name to some lists and
  not others is a type error rather than a silent divergence.

  Fixes the one real drift: `reconcile_routes` was missing from celilo's `HookName`,
  so caddy's public_web reconcile hook was a hook half the codebase did not believe
  in.

- ec95ed3: Write down two conventions that cost real work this week: land an approved
  proposal instead of leaving it open, and never trust a merged PR's own record
  after pushing to it again.
- 2dc7dd3: `CELILO_CORE_MODULES.md` documents the new `wireguard-manager` module — the
  `control_plane_vpn` consumer that turns enrolling an administrator's device from
  an operator editing `peers` by hand into a web page, with the private key
  generated in the browser and never leaving it.

  Documentation only in this package; the module itself ships through the celilo
  registry under its own `manifest.yml#version`.

- ccb9423: `GLOSSARY.md` gains the `private_web` entry, and the wireguard-manager change's
  task list records Phase 7 as proven end to end.

  The module fixes that came out of that proof ship through the celilo registry
  under `manifest.yml#version`, not here.

- d931c91: The `wireguard-manager` change's task list records every phase as complete. Each
  deliverable was verified present on `main` rather than ticked from memory.
- Updated dependencies [baf2c70]
- Updated dependencies [df52b5e]
  - @celilo/capabilities@2.0.0

## 0.27.0

### Minor Changes

- 682b18e: A capability factory is now told which module is calling it.

  `CapabilityFactoryContext` gains `consumerModuleId`, and the loader passes it.
  `createPublicWeb` has always received this; a `defineCapabilityFunction` factory
  did not, so a module-provided capability was structurally unable to scope state
  to its caller or offer an `unregisterRoutes()`-style method at all.

### Patch Changes

- 6e1c93d: The Ansible-collection integrity check can now report a failure (celilo#524).

  `verifyCollectionIntegrity` had three independent fail-open paths and returned
  `true` on all of them, so a tampered collection verified clean: an unparseable
  `MANIFEST.json` (the catch returned `true` behind a comment claiming it logged,
  which it did not), a manifest declaring no `FILES.json` checksum — the one field
  an attacker shipping the artifact fully controls — and a file set with nothing on
  disk to sample, where verifying zero files counted as verifying.

  It now returns one of three outcomes rather than a boolean. `unverifiable` is the
  state that was missing: a check that could not run tells you nothing about
  integrity, and folding it into `verified` is what let the check be switched off
  from inside the artifact it was checking. `mismatch` — something was checked and
  refuted — is reported distinctly, because the two send an operator to different
  places.

  Reporting stays **non-fatal**, deliberately. Whether a failed check should abort
  the install is a policy decision this change does not make: the check has never
  been able to fail, so there is no evidence about its false-positive rate.
  Escalating is now a one-line change at a single call site.

  Also fixes a bare `catch {}` in `getInstalledCollections` that silently dropped
  any collection with an unparseable version, so it read as not installed and was
  reinstalled on every run.

- 2fd5269: Machine occupancy is derived at the point of use instead of read from a
  write-only snapshot (celilo#773).

  `machines.assigned_module_ids` was a denormalised copy of a fact already in
  `module_infrastructure` and `module_systems`. It had one writer, which only ever
  appended; no reader that reconciled it; and no removal path at all — yet
  placement refuses any machine whose list is non-empty and does not name the
  module being placed.

  It had already diverged in both directions on the live fleet. Under-recorded:
  `briq` hosted a VERIFIED `iptables` and reported `None (available)`, so a second
  module could be placed onto an occupied box and `machine remove` would have
  removed it out from under a running module. Over-recorded and permanent:
  removing a module stranded its id forever, so placement rejected an empty
  machine citing a module that no longer existed and no command could clear it.

  Occupancy now comes from the two tables that own the fact, both of which cascade
  on module removal — so a machine frees itself with no bookkeeping step to
  forget. `assignModuleToMachine` / `unassignModuleFromMachine` (exported, zero
  callers) and `updateMachineAssignment` (the append-only writer) are deleted.

  `getModuleResourcesOnMachine` is deleted too: it returned hard-coded zeros
  behind a TODO, so the "capacity" check was really "is this machine big enough at
  all". That comparison survives, stated plainly; the accounting that never
  accounted for anything does not.

- b105f11: A refuted Ansible collection now refuses the import (celilo#524, policy half).

  `verifyCollectionIntegrity` was made able to fail; this decides what a failure
  means. The two states are treated differently on purpose:

  - **`mismatch`** — files on disk do not match the collection's own manifest.
    Ansible is about to execute that content and celilo cannot account for it, so
    `module import` refuses with a message naming the collection and the file.
  - **`unverifiable`** — the check could not run, most often because the
    collection ships no `file_manifest_file` checksum. That is a property of the
    publisher, not evidence of tampering, and blocking on it would refuse ordinary
    collections forever. It stays a warning.

  Refusing is cheap at this point specifically: collections are installed during
  `module import` and nowhere in the deploy path, so a false positive means "this
  module did not import", not "the fleet stopped deploying". No `modules` row
  exists yet either, so nothing is left half-created — which is why this is an
  import refusal rather than an ERROR state.

  Note this is self-attestation, not provenance: the checksums live inside the
  artifact being checked. It catches corruption and post-install modification, not
  a coherently re-signed tampered collection.

- 97bce55: `alerts sweep` names which alert each undelivered notification belongs to
  (celilo#450).

  The sweep already reported _why_ escalation declined, as counts by reason
  (`within_grace×2`). It did not say which alert each count referred to, so an
  operator asking "why was I not paged for _this_ alert" still could not answer it
  from the output — the same gap `noPolicy` was already fixed for, and the same
  reason the reason is reported at all.

  `SweepReport.skipped` becomes a list of `{ alertKey, reason }` rather than a
  count per reason. The aggregate line is unchanged; the counts are derived at
  render time so there is one source for both, and each skipped alert is now named
  beneath it.

- Updated dependencies [46f0111]
- Updated dependencies [682b18e]
  - @celilo/core@0.8.1
  - @celilo/capabilities@1.5.0

## 0.26.1

### Patch Changes

- 2bc005a: `celilo system doctor` now checks whether the hosts its modules run on are alive
  (celilo#728).

  Doctor reported "OK with warnings" while a Proxmox node was OFFLINE with
  `celilo-apt-repo` and `lunacycle` deployed on it. Every existing `Fleet runtime`
  check is a control-plane concern — the dispatcher, bus subscribers,
  capability-derived config, internal DNS — and none asked the most basic
  data-plane question. The node's status was already in `proxmox node list`;
  doctor simply never consulted it, and the condition surfaced only because a
  release run got an HTTP 502 from the apt repo that happened to live there.

  Three outcomes, each distinct:

  - A host that is **down** is a FAILURE, naming the host and every module it
    takes down with it.
  - A host celilo **tried and could not verify** is a WARNING, with the reason
    named per host. A cluster that will not answer its own API is not evidence of
    health, and the failure to answer may be the outage itself.
  - Everything verified is silent.

  Covers machine-pool hosts and container-service nodes alike. A machine-only
  fleet produces no unverified hosts at all — every placement resolves through the
  SSH probe.

## 0.26.0

### Minor Changes

- 1ea31fa: Add the `reconcile_clients` lifecycle hook name.

  A module can now declare a hook that reconciles the clients a self-service app
  has enrolled against what a VPN provider actually carries. A hook rather than a
  bus `handler` subscription because it needs capability injection — a handler
  gets none, and this must call `control_plane_vpn`.

  Name only: no module declares it yet, and the executor already dispatches any
  declared hook generically.

- 0d34751: Load `control_plane_vpn` from its provider module.

  Adds the `CAPABILITY_MODULE_MAP` entry pointing at
  `scripts/control-plane-vpn-functions.ts`. Without it the loader skips the
  capability entirely and a consumer is told the provider "does not provide" a
  capability it demonstrably does — the failure mode that gate
  (`capability-map-coverage.test.ts`) exists to catch.

  The `wireguard` module change that ships alongside is a registry release, not an
  npm one, and carries its own `manifest.yml#version` bump.

### Patch Changes

- 2a7188d: Record `control_plane_vpn` and `private_web` in the capability inventory, and
  `wireguard`'s new `provides` in the module inventory.

  Both docs ship inside the `@celilo/cli` package, and `control_plane_vpn` is
  already published — so the inventory was stale for a shipped capability.

- a9467f9: An alert reply that follows the page's own instruction is accepted (celilo#500).

  Every page ends with the literal line `reply <TOKEN>`, and `parseInbound`
  rejected exactly that: `reply` was neither an ack synonym nor a recognised
  leading word, so the message parsed as a two-word sentence and was discarded as
  `unrecognised` while the alert kept firing. Two consecutive real operator
  replies were lost this way.

  A leading `reply` is now dropped as instruction-echo, and trailing punctuation
  is stripped before the token is shape-tested — iOS inserts a full stop on a
  double space by default, and a one-word reply is exactly where that fires.

  The guard that matters is unchanged and now has its own cases: `<token> resolve`
  and `<token> silence 2h` are still refused rather than silently acknowledged,
  including when a `reply` precedes them.

- c3160e1: `machines_reachable` findings are keyed by hostname, so suppression can match
  them (celilo#596).

  The check subjected its findings on the machine's database UUID, producing
  `builtin:machines_reachable/machine:<uuid>`, while the suppression engine
  resolves a machine's ancestor key from its hostname
  (`builtin:machines_reachable/machine:<hostname>`). The two could never match, so
  an unreachable machine suppressed nothing and every module deployed on it paged
  independently — the exact cascade suppression exists to prevent.

  The UUID field is deleted from `MachineReachableResult` rather than left unused:
  its only reader was the defect. `disk-space.ts` already keyed on hostname and
  cites this issue as the reason.

- 50216d6: Recording a module operation's outcome can no longer destroy the error it was
  called to record (celilo#737).

  `failOperation` and `completeOperation` wrote to `module_operations` with no
  guard. On celilo-mgr a `SQLITE_BUSY` inside `failOperation` propagated out of the
  catch block that called it and REPLACED the deploy's own error, so the operator
  was shown a database-locking problem and never learned what the deploy actually
  did wrong — that error was destroyed and is unrecoverable. It also skipped the
  `emitDeployFailed` that follows the call, so the event bus never learned the
  deploy had failed, and the module was left `INSTALLED` while in fact verified.

  Both writers now record through one guarded helper that logs a persistence
  failure as a secondary warning and returns. `startOperation` deliberately still
  throws: its row IS the in-flight lock `checkInFlight` reads to refuse a backup
  during a deploy, so a silently-missing row would let the two run together.

- Updated dependencies [4c61166]
- Updated dependencies [1ea31fa]
  - @celilo/capabilities@1.4.0

## 0.25.1

### Patch Changes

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

- e79556d: Give the DNS-ingress allocate-and-reserve guard a test, by making it callable.

  `dns_ingress_ip` is allocated once and reused on every later `module generate`.
  Losing that is not a crash: it re-allocates a different address each run,
  silently moving the address internal clients use to reach DNS, while every
  command still reports success. `module generate` runs repeatedly over a module's
  life, so "on the second run" is the normal case, not an edge one.

  It had no test at all, because the logic was a branch inside a 900-line
  function — an invariant nothing can call is an invariant nothing can test. It is
  now `ensureDnsIngressIp`, behaviour unchanged, with eight tests covering reuse,
  reservation, per-module isolation, opt-in by `source: infrastructure`, and the
  actionable failure when the internal subnet is unset.

  Proven to fail (Rule 7.6): removing the guard reddens exactly the two stability
  tests and nothing else.

- 1aad5d7: Test the Proxmox client over the wire, against the same handlers the rig serves.

  `proxmox.ts` hand-rolls `node:https` across 1,169 lines and its existing
  240-line test covers only the pure helpers — not one assertion reached the wire.
  The auth header, the `{data}` envelope, the 401 path, every non-2xx branch and
  the form-encoded POST body were all unasserted, in the file that talks to the
  hypervisor.

  Fourteen tests now cover them, driven against `@celilo/terraform-fake` — the same
  handler set `Dockerfile.proxmox-sim` serves to Terraform, so the unit tests and
  the e2e cannot come to believe different things about what Proxmox returns.

  Proven to fail rather than assumed: breaking the auth header and the POST
  content-type reddens exactly the two tests that assert them.

- c94a865: Give the `stdout-is-undecorated` setup hook a budget as large as the work inside it.

  The hook spawns `module import`, budgeted 60s, but bun's DEFAULT hook timeout is
  5s — so the hook killed the import at 5001ms. The failure surfaced as
  `status: null` with an empty stderr, which reads as "module import is broken"
  rather than "this hook is not allowed to take as long as the work inside it".

  `module import` runs ansible-galaxy, measured at ~7s locally. CI is under 5s, so
  the suite was green there and red on any slower machine.

- Updated dependencies [b299127]
- Updated dependencies [be72866]
- Updated dependencies [04f1265]
  - @celilo/capabilities@1.3.0
  - @celilo/event-bus@0.6.0

## 0.25.0

### Minor Changes

- a3b1c3e: celilo owns the network namespace: a module requires a network, it never defines one

  A module manifest can now declare `requires.networks: [{ name: <network> }]`. The
  requirement names the network and carries no value — a `subnet:` on the requirement is
  rejected by the schema, with a message saying why.

  When a required network has no `network.<name>.subnet` in system config, the deploy asks
  for one in its interview phase, before generation and before any hook runs. The question
  goes over the generic bus interview, so it is answerable by whatever responder is
  attached and behaves the same headless as interactive. A well-known name is offered a
  suggested range from `schemas/system_config.json`'s new `suggested` field — an offer in a
  question, never a seeded row: `system init` still seeds no network addressing.

  Also fixes a `$system:` derivation that could never resolve a key containing a hyphen.
  `derive_from: "$system:network.control-plane-vpn.subnet"` looked up `network.control` and
  threw, silently swallowed for optional variables — so technitium's `vpn_subnet` and
  `secure_mgmt_subnet` had never resolved.

## 0.24.1

### Patch Changes

- bf9efcc: `module config set` now refuses every value celilo derives, not just
  infrastructure ones, and `config get` / `module status` stop presenting a derived
  value as if the operator had chosen it.

  `set` previously refused only `source: infrastructure`. Setting a `capability`-
  or `system`-sourced value reported success, wrote the row, and was discarded on
  the next deploy — `celilo module config set authentik auth_url …` being the live
  example. Each source now gets a refusal aimed at its own upstream, because fixing
  the source fixes every consumer at once where pinning one module hides the
  divergence.

  `config get` shows derived values in their own labelled section, read from the
  resolution context rather than the config rows, so it reports what celilo
  computes right now — including values that were never written down.

  Note for anything else that needs this distinction: `source` is the authority,
  never the presence of a `derive_from`. `iptables` declares `firewall_ip` as
  `source: user` with `derive_from: "$machine:ipAddress"` because `$machine:`
  derives are answered by the config interview. Treating it as derived would refuse
  an operator correcting their own firewall address.

- 7eb13c0: Hooks and capability factories now see derived config values that were never
  written to `module_configs`.

  `loadHookConfigMap` read that table and nothing else, so a derived variable with
  no stored row was invisible to every hook and every capability factory. On
  2026-08-14 that was `technitium.vpn_subnet`: split-horizon DNS got no view for
  the admin VPN, queries from it returned NOERROR with zero records and fell
  through to public DNS, and the forge became unreachable while every service
  reported healthy. The map is now completed from the resolution context, which
  recomputes derived values from their current upstream.

  `buildResolutionContext` is split in two so that read is safe to do: it keeps
  its provisioning side effects (seeding config rows, allocating addresses,
  recording the deployed system), and a new `readResolutionContext` computes the
  same values without writing anything.

  Also fixes the substitution that made `vpn_subnet` unresolvable in the first
  place: `$system:` keys may contain hyphens, so `$system:network.control-plane-vpn.subnet`
  and `$system:network.secure-mgmt.subnet` now resolve instead of stopping at the
  first hyphen, failing, and — being optional — vanishing without a word.

## 0.24.0

### Minor Changes

- ff979d6: `celilo audit` reports firewall interface classification: every interface celilo
  cannot attribute, by name and address, plus the blocking conditions a converge
  refuses on — a carrier-grade NAT leg, an ambiguous external edge, and a default
  route leaving through neither the internal nor the external leg.
- 1c1be3b: Add `celilo firewall interface list [<hostname>]` — how celilo classifies each
  interface on a firewall (zone, external, or unaccounted for), and what the next
  converge will do about anything it cannot attribute. Read-only: it classifies
  from recorded state and never touches the box, so it is safe to run against a
  firewall whose converge is refusing.
- 609bc24: `detectZoneFromIp` returns `'unknown'` instead of claiming `'external'` when no
  declared subnet contains an address. `machine add` resolves that honestly: a
  publicly routable address becomes `external`, and a private address in no
  declared subnet fails asking for `--zone` rather than being labelled as facing
  the internet. Its per-interface listing now says "unaccounted for" instead of
  `(external)`.
- 234ffec: Per-module backup cadence is now the operator's to set. `celilo module config set
<module> backup_schedule <cadence>` overrides whatever the module's manifest suggests,
  `celilo module config unset <module> backup_schedule` returns it to following the
  manifest, and `celilo module status` shows both the value in effect and where it came
  from. A cadence is a named period (`hourly`, `daily`, `weekly`, `monthly`), a duration
  (`6h`, `90m`, `3d`), or `manual` to opt out; anything finer than the hourly backup sweep
  is refused rather than accepted and silently never served. Both commands are reachable
  over MCP with no new tools.

  Resolution happens at read time, so a corrected manifest now reaches every install that
  has not overridden it.

  **Behaviour change — backup staleness alerts shift.** The threshold table is replaced by
  `cadence + max(1h, cadence × 0.1)`, because a table cannot answer for a custom duration.
  On modules nobody has overridden: `hourly` unchanged at 2h, `daily` 25h → 26.4h (later),
  `weekly` 8d → 7.7d (**earlier** — the only direction that can page sooner, by ~7h), and
  `monthly` 32d → 33d (later).

  Two fixes ride along. A module whose cadence is `manual` no longer raises a
  `backup_missing` finding forever — the only remediation offered was the very thing the
  operator declined. And the run path and the alert path now measure backup age from the
  same column (`backups.completedAt`); the run path measured from `startedAt`, so the two
  disagreed by however long the backup itself took.

- d52ff85: A module's health-check cadence is now operator-settable and resolved at read time:
  `celilo module config set <module> health_check_interval <cadence>`, `manual` to stop
  watching it, `module config unset` to follow the manifest again. `celilo module status`
  shows the effective cadence and its source.

  This closes a failure that was silent in both directions. The cadence used to be seeded
  onto the `monitors` row at first deploy and never reconsulted, so an author who corrected
  a bad interval never reached an existing install — and since nothing ever wrote
  `monitors.intervalMinutes` after that insert, an operator's only way to re-cadence a
  module was raw SQL against `celilo.db`.

  `monitors.intervalMinutes` and `monitors.enabled` are now meaningful for `builtin_check`
  rows only. New `celilo monitor set-interval <check> <cadence>` re-cadences a built-in
  check in place, keeping its alert history. `monitor set-interval`, `monitor enable` and
  `monitor disable` refuse a module target and name the per-module command instead.

  **A module whose effective cadence is `manual` raises no health-coverage finding.** The
  check exists to catch blindness nobody chose; an opt-out is a recorded decision, and a
  finding asking for the action the operator just declined can never be cleared.

  `celilo system migrate` — which the `.deb` postinst runs on every apt upgrade — carries
  existing monitor rows into `module_configs`: a cadence that diverges from its manifest is
  written as an override, and a disabled monitor becomes `manual`. Without that step this
  upgrade would silently revert every operator's cadence and resume watching modules they
  had stopped watching. It is idempotent and writes only where no override exists.

- 1c2a59e: Backup retention is now the operator's to set, per dimension:
  `celilo module config set <module> backup_retention_count <n>` and
  `backup_retention_max_age_days <n>`, each overriding whatever the module's manifest
  suggests and each removable with `module config unset`. `celilo module status` shows
  both dimensions with their source.

  An unset dimension is **unbounded**, never a default bound. `backup.retention` is an
  optional manifest block, so a module that omits it prunes nothing today — its inner
  `count: 7` / `max_age_days: 30` defaults never apply. Had setting one dimension let the
  other fall back to those defaults, an operator asking to keep 3 copies would have
  silently armed a 30-day deletion on a module that had been keeping everything.

  The four sites that read `manifest.backup.retention` directly — the backup sweep,
  `backup create`, and `backup prune` twice — now resolve through one accessor. That
  duplication is the same shape that let the schedule readers drift apart.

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

- d509cac: fix: classify interfaces against every declared network, not just the six zones

  The classifier was fed `network.<zone>.subnet` for each entry of `NETWORK_ZONES`.
  celilo also declares networks that are not placement zones — `wireguard`'s
  `on_install` writes `network.control-plane-vpn.subnet` — so that declaration was
  invisible and `wg0` could not be attributed. The converge refused on it, and on a
  firewall that already had a baseline it would have gone further and ISOLATED the
  interface: celilo shutting down the admin VPN, which for a remote operator is the
  way back in.

  Two separate faults had to be fixed for the design's stated behaviour ("the
  firewall classifies `wg0` by the same subnet containment it uses for every other
  leg") to actually happen:

  - The source is now the config itself — every `network.*.subnet` row — so a
    hardcoded list cannot fall behind the networks celilo declares.
  - It is read LIVE at converge time rather than snapshotted when the capability is
    built. `wireguard` declares the subnet and brings `wg0` up inside ONE hook run,
    deliberately and in that order, and a snapshot taken before any hook ran cannot
    contain a declaration written during it. Injected the same way, and for the same
    reason, as the trusted-source store.

  `celilo firewall interface list` had its own copy of the zones-only walk, and
  would have reported `wg0` as ALIEN — "this will be isolated" — about an interface
  the converge leaves alone. It now uses the same reader, so the report and the
  converge cannot disagree.

  Also fixes `wireguard`'s `network_declared` health check, which compared the whole
  `key = value` line printed by `celilo system config get` against a bare subnet and
  so could only ever fail. It had never passed against the real CLI; every unit test
  injected a stub returning the bare value.

- 963b1d5: e2e: derive the firewall's zone legs from the topology, not a hand-passed list

  `deployFirewall({ zones })` let a test declare which zones the firewall serves
  independently of the legs the topology actually gives it. Every caller passed a
  subset, so `provided_networks` — which is what writes `network.<zone>.subnet` —
  covered fewer zones than the firewall had interfaces on. Two legs therefore had
  no declared subnet, and interface classification correctly refused to converge
  over interfaces celilo could not attribute.

  Both the declared zones and the provided networks now come from
  `firewallZoneLegs(topology)`, so they cannot disagree. `opts.zones` is deleted
  rather than defaulted (Rule 3.9).

  Also adds a gate asserting that a module hook writing its own config through
  `celilo module config set` writes a key its manifest declares.

- e2fa220: Record axon's DHCP behaviour in the module inventory: the Q1000K's pool-value
  regeneration and the two mechanisms that hold against it, plus the new optional
  `dhcp_pool_start`/`dhcp_pool_end` bounds and why they matter — celilo's IPAM
  allocates on the same subnet the router leases from and has no knowledge the
  DHCP pool exists, so nothing otherwise stops the router handing out an address
  celilo already assigned.

  Docs only; `CELILO_CORE_MODULES.md` ships inside the `@celilo/cli` tarball.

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

- Updated dependencies [1c1be3b]
- Updated dependencies [e95a08b]
- Updated dependencies [d4e6434]
  - @celilo/core@0.8.0
  - @celilo/event-bus@0.5.0
  - @celilo/capabilities@1.2.0

## 0.23.0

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

- ebcd994: `module remove` now stops and marks the module ERROR when its `on_uninstall` hook fails, instead of asking whether to continue.

  `on_uninstall` is what withdraws a module's cross-module state — port forwards, DNS records, web routes. If it fails, that state may still exist and there is no record of how much the hook managed before dying. Previously this asked "Continue removing the module anyway?" in a terminal and **silently continued** when not attached to one, so every scripted removal orphaned that state by default, and the module was deleted with no trace beyond a `module_operations` row.

  The module is now left in place, marked `ERROR` with the reason, so `module list` and `system doctor` show it. The way forward is deliberate: inspect what the hook left behind, clean it up, then re-run with `--force`, which now means "I have remediated this by hand; delete the record anyway" rather than "try again".

  **Breaking for automation that relied on the old silent-continue.** A script removing a module whose teardown fails will now fail rather than proceeding; add `--force` where orphaning is genuinely intended.

### Patch Changes

- b9f1be8: Add the shared address classifier: `isPubliclyRoutable`, `parseIpv4` and one
  `subnetContains`. RFC 6598 carrier-grade NAT is no longer treated as publicly
  routable, so an address the caller cannot be reached at can never be selected as
  a firewall's external edge. The two other CIDR containment implementations — the
  backend's `ipInSubnet`, which mishandled `/0`, and the e2e harness's `inCidr` —
  are deleted rather than aliased.
- be474ec: Clarify in CLAUDE.md that the repo-root test gate is `bun run test`, not a bare `bun test`.

  The two are different commands and only the first is the gate. `bun run test` runs each workspace package's suite with that package's cwd (`bun run --filter '@celilo/*' test`). A bare `bun test` at the repo root does unscoped discovery with the wrong cwd, which fails 668 tests that are entirely artifacts of the invocation, and additionally runs the Docker e2e suites without taking the cele2e run-lock.

- 319eacf: Document the cele2e foot-guns that present as code bugs, and how to get a new e2e fixture right in one run.

  Adds to CLAUDE.md: `cele2e down` deletes the ssh-keys volume so `build-infra` must follow it; never `docker image prune` (it removes cached base images and forces a full rebuild plus a Docker Hub re-pull); a `--keep`'d stack blocks the next run with exit 3 and reading the latest results dir then returns the _previous_ run's numbers; hand-probing a kept stack mutates it. Plus fixture guidance — copy the whole known-good config from the module's existing e2e test, `--accept-aspects` for aspect-declaring modules, earmark every machine because placement is first-fit by zone, and parse clack-prefixed CLI output rather than matching on raw prefixes.

- a8b2486: Fix `bun test` from the repo root, which was failing 668 tests for one missing path candidate.

  `src/test-utils/setup-test-db.ts` carried its own copy of `findMigrationsFolder()`, and the copy had drifted from the exported one in `db/client.ts`: it listed only CWD-relative candidates and was missing the `join(currentDir, '../../drizzle')` fallback that resolves relative to the source file.

  Run from `apps/celilo` the first candidate (`./drizzle`) hit and everything passed. Run from the **repo root** — which is where CLAUDE.md says to run the gate — every candidate missed, `setupTestDatabase` threw, `db` was never assigned, and each affected suite then failed a second time in its own `afterEach` on `db.$client`. One missing path candidate presented as hundreds of unrelated-looking assertion failures across the alerting, backup and deploy suites.

  The duplicate is deleted and the shared helper imported instead.

- edcb4ae: Make every JSON-emitting CLI command emit JSON that parses (celilo#698).

  `cli/index.ts` writes a `CommandResult` straight to stdout when it carries
  `rawOutput: true`, and otherwise routes it through the renderer that prefixes
  each line with `│  ` and wraps it in ANSI colour. Three JSON payloads never set
  the flag, so their stdout could not be `JSON.parse`d: `events.ts`'s shared
  `jsonResult()` helper (which every `celilo events` JSON verb returns through —
  16 call sites, including `status`, `tail`, `list-subscribers` and
  `list-pending`), the `events respond` exit summary, and `module health --json`.

  The workaround had been documented rather than fixed: CLAUDE.md and
  `docs/RUNNING_CELE2E_TESTS.md` both told readers to pipe `events tail` through
  `sed 's/\x1b\[[0-9;]*m//g'` first. That guidance is removed, and `events tail`
  now pipes into `jq` directly.

  Two gates come with it: a table-driven test that spawns the real CLI and parses
  its raw stdout, and a static scan that fails on any `message: JSON.stringify`
  result object missing `rawOutput`.

- 7361542: `module pause --stop-infra` now acts only on infrastructure celilo provisioned for the module.

  A machine-pool system is reported as **not applicable** rather than attempted. The reason is ownership, not capability: a machine is operator-pre-provisioned, may predate celilo, and may run work celilo has never been told about, so stopping it or its services reaches outside what celilo owns — the same principle as a module not owning its host's size. celilo-provisioned containers are still stopped, and a systemless driver module still reports nothing to stop. None of the three fails the pause.

- Updated dependencies [b9f1be8]
- Updated dependencies [6bf715e]
- Updated dependencies [eb0dcbd]
  - @celilo/capabilities@1.1.0
  - @celilo/core@0.7.0
  - @celilo/cli-display@0.2.0

## 0.22.0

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

### Patch Changes

- Updated dependencies [2d96541]
- Updated dependencies [f25be78]
  - @celilo/capabilities@1.0.1
  - @celilo/event-bus@0.4.0
  - @celilo/core@0.6.0

## 0.21.0

### Minor Changes

- 587326d: Public DNS reachability, part 1 of 2: delete the ability to supply an address,
  and check the result from outside the fleet.

  **BREAKING (`dns_registrar`):** `RegisterHostRequest` no longer has an `ip`
  field, and `DnsRegistration` no longer has one either. The address a name
  resolves to is the source IP of celilo's own update, re-derived on every assert.
  No caller passed `ip` — the last one that did was a defect (#643) already fixed
  — so this removes a parameter whose contract could not be honoured: a supplied
  address has no expiry, no re-derivation and no validation, so it is right on the
  day it is passed and silently wrong from the next address change onward.

  That is not hypothetical. `refresh_registrations` replayed the stored value
  every 15 minutes, so rows written before #464/#466 republished a dead address
  indefinitely, reporting success each time. Five public names went dark for nine
  days — including `apt.celilo.computer` and the module registry — while every
  in-fleet check stayed green, because the split-horizon resolver answers with an
  address that IS reachable in-zone.

  - **The `ip` column is dropped from `dns_registrations`, and that migration is
    the sweep.** Fixing only the write path leaves every armed legacy row armed
    until somebody redeploys the module that owns it. A migration test against a
    fixture database at the old schema covers the case e2e structurally cannot:
    it always starts from an empty database, so it can only ever hold rows the
    code under test wrote.
  - **New `public_dns` audit category**, schedulable as a `builtin_check` monitor.
    Resolves every ledger name through an off-fleet resolver
    (`public_dns.resolver`, default `1.1.1.1`) and compares it against the address
    the fleet appears to come from per an echo service (`public_dns.echo_url`).
    celilo now refuses to use its own resolver for this — a check that quietly did
    would pass forever, which is the original bug one layer up. A divergence is a
    finding only once it outlives the record's own TTL, and consecutive runs that
    obtain no evidence become their own finding rather than silence.
  - **`companionHostname`** — `www.<domain>` and `<domain>` are one name pair.
    Added here, as one implementation, because both the registrar (which claims
    the companion) and the web provider (which serves its redirect) must agree.
    Its consumers land in part 2.
  - **The ledger keeps every consumer of a name, not the last one to assert it.**
    Rows die by FK cascade on that column, so a single value decided when a live
    record was forgotten — removing caddy from this fleet would have
    cascade-deleted names `authentik` and the site modules still serve.
  - `celilo dns registrations` drops the IP column (there is none) and lists every
    consumer plus whether the name was declared or claimed as a companion.

  **Part 2** (`namecheap`, `caddy`, and the e2e that proves the check fires) lands
  after this publishes: a module resolves `@celilo/capabilities` from npm on
  purpose — it must be checked against the copy it actually bundles and runs
  (ISS-0104) — so it cannot consume `companionHostname` until this release exists.

### Patch Changes

- 0156d49: Honor a bus subscriber's declared `timeout_ms` when running its hook (celilo#622).

  The value was validated, stored, displayed — and never consulted. The dispatcher
  already capped the handler subprocess at `timeout_ms`, but inside that subprocess
  the hook executor applied its own hardcoded 60s total / 30s idle defaults, so the
  declaration never reached the thing it was meant to bound.

  `celilo events run-hook` now passes the subscription's `timeout_ms` down through
  `runNamedHook` to the executor. An explicitly declared timeout also **replaces**
  the 30s idle heuristic rather than being capped by it: honoring a declared 120s
  total while still killing at 30s of silence would honor the declaration in name
  only, which is exactly how namecheap's ddns `refresh_registrations` was being
  abandoned every 15-minute tick.

- 1f312e7: doctor: stop reporting celilo's own bus subscribers as fleet drift (#624)

  `checkSubscribers` judged every row in the bus `subscribers` table against the
  deployed modules' manifests, so the subscribers celilo core registers itself —
  the alerting, backup and operations sweeps — were stale by construction on
  every install, and the warning could never clear. It now only judges
  module-owned rows, told apart by the `registered_by` provenance the bus already
  stores rather than by an allowlist of names.

  The finding is also no longer advertised as auto-fixable when the only drift is
  a stale row: `celilo events resync-subscriptions` upserts from manifests and
  never deletes, so `system doctor --fix` was running a guaranteed no-op and
  calling it a fix. A stale row now points at `celilo subscribers remove`.

- 587326d: `system migrate --status` tests no longer pin the head migration by name.

  They asserted on `0019_backup_pid` literally, so every migration added
  afterwards broke two tests that have nothing to do with it. The head is now
  read from the journal; the `backups.pid` assertion stays literal because that
  missing COLUMN is the celilo#604 case a table count cannot see.

- 4b3a5dd: Bring the module scripts up to the `dns_registrar` contract that #654 shipped.

  #654 deleted `ip` from `RegisterHostRequest` and `DnsRegistration` but left the
  module-side references behind, on the reasoning that modules resolve
  `@celilo/capabilities` from npm and so would keep compiling against the
  published `0.11.0` — which they do, on an ordinary PR.

  They do not on a **Version Packages PR**. That bumps `@celilo/capabilities` to
  a version the registry does not have, which is exactly when
  `scripts/workspace-fallback.ts` (celilo#642) redirects every module to the
  workspace copy — the artifact about to be published. So the release PR was the
  first thing to typecheck the modules against the new contract, and it went red
  on eight errors across namecheap, forgejo and authentik.

  No behaviour change beyond the contract: namecheap stops destructuring and
  forwarding an `ip` it can no longer be given, and three registrar fakes in tests
  stop echoing a field that does not exist. `expect(req.ip).toBeUndefined()`
  becomes `expect(Object.keys(req)).toEqual(['fqdn'])` — the same invariant, now
  that the old spelling is unrepresentable.

  Verified in the condition that actually failed: bump capabilities to an
  unpublished version, run `sync-consumer-pins`, and `check:modules` is clean —
  as well as in the ordinary published-pin condition.

- 4984f0f: test: pin the subscriber-naming invariant `checkSubscribers` classifies by (#624)

  The stale-subscriber check tells core-owned rows from module-owned ones by a
  naming convention — module rows are scoped `<registered_by>.<sub>`, core rows
  are not scoped under their registrar id — that #646 documented but nothing
  enforced. Two guards now assert it at the sites that establish it: no core
  registrar produces a module-shaped row, and `resolveSubscription` always scopes
  the name under the id it stamps in `registeredBy`.

- Updated dependencies [587326d]
  - @celilo/capabilities@1.0.0

## 0.20.0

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

### Patch Changes

- 1b6fe73: Resolve abandoned backup records independently of whether their staging survived.

  The backup sweep marked a killed backup's record `failed` only as a side effect
  of reclaiming that record's staging directory. A record whose staging was
  already gone was never visited and stayed `in_progress` forever — 107 of them on
  celilo-mgr, the oldest from June, none reachable by the reaper because their
  directories had been cleared by hand during the incident.

  Not an edge case: `/tmp` is declared `D` in tmpfiles.d, so any backup killed
  before a reboot loses its staging and becomes permanently unresolvable under the
  coupled design.

  Reclaiming disk and correcting records are now two obligations that share a
  predicate rather than one obligation with two effects. `resolveAbandonedBackups`
  walks every `in_progress` record and calls the same `reclaimReason` the reaper
  uses, so the TTL-versus-pid-reuse reasoning still has exactly one home. Records
  predating the `pid` column resolve on age alone instead of lingering.

- Updated dependencies [778528e]
- Updated dependencies [5f6a79d]
  - @celilo/core@0.5.0
  - @celilo/event-bus@0.3.0
  - @celilo/capabilities@0.11.0

## 0.19.0

### Minor Changes

- 50072e0: An upgrade now restarts the dispatcher, and a migration can be interrogated (celilo#604).

  Landing 0.18.0 on celilo-mgr found three gaps that share one shape: the upgrade path could install new code but not make it run, and could not prove it had.

  - `celilo events restart-daemon [--system]` — new. Cycles the dispatcher through its supervisor and verifies on the **bus** that a new process is live reporting the installed `@celilo/event-bus` version. It stops any live dispatcher the supervisor does not own first: an orphan (PPID 1) is invisible to `systemctl restart`, and the one-dispatcher-per-bus guard then crash-loops the unit while the old code keeps serving — with `systemctl` returning 0 into exactly that state.
    System scope goes through `sudo`, and `celilo-bootstrap` ships a scoped grant (`/etc/sudoers.d/celilo-events-restart`) for exactly those two `systemctl` invocations — the unit is root-owned and celilo runs unprivileged, so without it every upgrade would take the honest-but-useless "dispatcher still on old code" branch forever.
  - `celilo apt-upgrade` now restarts the dispatcher after migrating, so it leaves the fleet running the code it just installed. A failure at that step fails the command and names which steps did complete. Previously celilo-mgr ran event-bus v0.1.8 for nine days after apt installed v0.2.0.
  - `celilo system migrate --status` — new. Reports applied count, the latest applied migration **by name**, and pending ones by name. It opens the DB read-only on purpose: `getDb()` auto-migrates on open, so a status routed through it would repair the state it claims to report.
  - `celilo system doctor`'s schema check now also fails on an unapplied journal migration, and its summary names tables **and** columns. The check was already column-aware; the summary said "all 35 schema tables present", which reads as though columns went unchecked — and sent a rollout to `sqlite3` over SSH to confirm a column migration the doctor had in fact verified.

  Both new surfaces get MCP tools automatically (`celilo_events_restart_daemon`, `celilo_system_migrate` with `status`), so an MCP-driven rollout no longer needs an SSH exception.

### Patch Changes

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

- c1980c4: Refuse to install a second same-named dispatcher unit, and make the doctor check supervision rather than a file's existence.

  `celilo-events.service` is the unit name in BOTH the user and the system scope, so the
  two are different services that look identical in every operator-facing string. On
  celilo-mgr that produced a dead system unit alongside a live user-scope one: `systemctl
status celilo-events.service` reported `inactive (dead)` while the dispatcher ran fine —
  and it is how the box came to run two dispatchers for 40 days (#580).

  - `celilo events install-daemon` — which defaults to **user** scope — now refuses when
    the other scope already has a unit, naming it and how to remove it. `--print` still
    renders (it creates nothing, and the celilo-mgmt Ansible role captures it), reporting
    the conflict as `conflict` on the plan.
  - `checkDispatcher` compares the running dispatcher's pid against each installed unit's
    `MainPID` instead of testing that a unit file exists, and fails when they disagree or
    when both scopes are installed. A probe that cannot reach systemd returns null and the
    check makes no supervision claim — ignorance is not evidence of an orphan.

- Updated dependencies [b94ecf4]
- Updated dependencies [50072e0]
  - @celilo/core@0.4.0

## 0.18.0

### Minor Changes

- 5dad669: A firewall is now told every network behind it, and `vpn` becomes a defined network zone.

  Three related changes, all in service of a downstream firewall being able to translate for everything it fronts:

  - The capability-loader passes `lanSubnet` (from `network.internal.subnet`) and `frontedSubnets` (every `network.<zone>.subnet` except the LAN) to the firewall capability. A downstream firewall's egress interface is its LAN leg, so the rule that translates a network toward the internet is the same rule that translates it toward a host on the LAN. Every network behind the firewall needs one; the LAN itself must be excluded, or LAN-to-LAN traffic crossing the firewall would be rewritten for nothing. Declaring `network.<zone>.subnet` is now sufficient to have a zone translated — no module registration required.

  - `NETWORK_ZONES` gains `vpn`, the remote-access client subnet, kept distinct from `external` (a cloud/VPS provider's network). `network.vpn.subnet` was already a valid config key and already consumed by technitium; the enum simply did not know the zone existed. Defining a zone activates nothing — per progressive-zone-disclosure, a zone becomes real only when something declares its subnet.

  - `AllocatableZone` now excludes `vpn` as well as `external`: a VPN client's address is assigned by the module terminating the tunnel, so IPAM allocating into that subnet would collide. `IpamZone` is aliased to `AllocatableZone` rather than being a hand-written duplicate, and the `zone !== 'external'` guard in the variables context — written when `external` was the only externally-addressed zone — is now `isAllocatableZone(zone)`.

- 0281594: Add a `disk_space` built-in check, schedulable as a monitor.

  A filling filesystem had no detector anywhere in the fleet. celilo-mgr climbed
  to 34% at ~4.8 GB/hour on leaked backup staging and the only reason anyone
  noticed was an operator running `df` by eye — all eighteen configured monitors
  watched module health or machine reachability, none looked at disk.

  `celilo monitor add disk_space --interval 15m` now schedules it alongside
  `machines_reachable`. Thresholds are deliberately early — `drift` at 85%,
  `blocked` at 95% — because a check that fires at exhaustion reports an outage
  instead of preventing one.

  The management box is **measured, not exempted**. `probeMachines()` reports the
  local host reachable without probing it, which is right for reachability and
  wrong for disk: the management server stages backups, caches modules and writes
  the logs, so it is the likeliest host to fill and the one that did. Local reads
  `statfs`; remote runs `df -P /` over the same bounded SSH. `percentUsed` matches
  `df`'s capacity semantics so an alert and an operator's own `df` agree.

  An unmeasurable host records a `todo` finding rather than reading as healthy —
  it never pages, because `machines_reachable` is already alerting for that host.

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

- 4472e25: Reclaim backup staging independently of how the backup process ends, and give
  the scheduled sweep a budget that fits the work.

  The sweep inherited the event bus's 60s default timeout against a forgejo backup
  that needs ~5.5 minutes, so the dispatcher SIGTERMed it mid-encrypt every time —
  and `backup-create.ts` cleans up in a `finally`, which a signal never runs. With
  `max_attempts: 3` that stranded three staging directories an hour: 27 GB in 5.7
  hours on celilo-mgr, while the forge went five days with no usable backup.

  - New `services/backup-staging.ts` reaps staging whose owner is provably gone —
    record absent, record terminal, pid dead, or past a 6h TTL. Kill-mode
    agnostic by construction, so it covers a timeout, an OOM, a Ctrl-C and a
    reboot alike. A live backup is always kept; an unrecognised name is ignored.
  - The sweep states `timeoutMs` (4h) and `maxAttempts` (1) explicitly instead of
    inheriting the bus defaults, and now runs the reaper before creating staging
    of its own.
  - `celilo system migrate` arms the sweep subscriber, so a corrected budget
    reaches an existing fleet on apt upgrade rather than waiting for some module
    to be touched.
  - A backup reclaimed while still claiming `in_progress` is marked failed, so
    `celilo backup list` stops showing phantom in-flight backups and the freshness
    audit cannot read a dead attempt as a fresh backup.

  Adds a nullable `backups.pid` column (migration 0019).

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

- Updated dependencies [f526a98]
- Updated dependencies [5cf6821]
- Updated dependencies [163e6aa]
- Updated dependencies [f7177a3]
  - @celilo/capabilities@0.10.0
  - @celilo/cli-display@0.1.10
  - @celilo/event-bus@0.2.0
  - @celilo/core@0.3.2

## 0.17.0

### Minor Changes

- cdb7d7d: Add a `transport_reads` audit check that pages when celilo stops being able to
  read replies off a notification transport.

  Every other signal proves the wrong half: `send` succeeding proves outbound, a
  daemon answering its API proves a socket. Neither can see the return leg fail,
  and for a week none of them did. This asserts the contract from first-hand
  evidence — the recorded outcome of the reads the poller already performs —
  rather than probing, because a probe would drain the queue and eat the
  acknowledgement it exists to protect.

  Also fixes a silent gap: `ALL_CATEGORIES` is a plain array, so a new audit
  category compiled fine and never appeared in the TUI. A test now asserts it
  matches the exhaustive `CATEGORY_LABELS` record.

### Patch Changes

- 505d887: Document module auto-upgrade (registry-poll CD) as a shipped capability.

  CD's pull half — the timer-driven registry poll that upgrades opted-in modules
  unattended — has been working on the production fleet since 2026-08-01 but was
  documented only inside `openspec/changes/build-bus-poll-cd`, i.e. as proposed
  future work. Nothing in `openspec/specs/` covered it, and
  `CELILO_SUBSYSTEMS.md` described `celilo apt-upgrade` (celilo upgrading itself)
  with no entry for the loop that upgrades the modules celilo manages — two
  different subsystems that are routinely confused.

  Adds `openspec/specs/module-auto-upgrade/spec.md` and the corresponding
  `CELILO_SUBSYSTEMS.md` entry. Patch rather than an empty changeset because
  `CELILO_SUBSYSTEMS.md` is in `apps/celilo/package.json#files`, so the stale copy
  ships to consumers of `@celilo/cli`.

  The spec records two things that are easy to get wrong and cost real time:

  - The subscription handler must pass `--poll` explicitly. The dispatcher appends
    the event id positionally, and `module upgrade`'s module-name argument is
    optional, so a bare handler consumed the id as a module name and failed every
    tick — 3108 abandoned deliveries with nothing reporting it.
  - `upgrade_policy=always-safe` guarantees safe _posture_, NOT a backup. The
    backup additionally requires the target manifest to declare an `on_backup`
    hook; without one the upgrade warns and proceeds. Harmless for a static site,
    not harmless for a data-bearing module whose config reads `always-safe` and
    looks protective.

- ac1f712: Record what every inbound read attempt produced, including the failures.

  The only per-transport state celilo persisted was the receive cursor, and a
  failed read produces no cursor — so `writeCursor` returned early and nothing was
  written. The store could not represent a failure at all, which is why "this
  transport has not been readable for a week" and "nobody replied for a week" left
  identical traces.

  Every attempt is now recorded with its outcome, and the last SUCCESS is carried
  forward across failures, so a read failure reports how long it has been since
  one worked: `signal COULD NOT BE READ: … (last read OK 3h ago)`.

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

- Updated dependencies [9308e38]
  - @celilo/core@0.3.1

## 0.16.2

### Patch Changes

- 6918126: Scope a module's dirty-tree check to that module (#544).

  `collectGitInfo` ran `git status --porcelain` with the module directory as cwd
  and no pathspec. `git status` reports the whole repository regardless of cwd, so
  the scoping never happened: every module was judged against every other module's
  changes plus the repo root's.

  This aborted the module-registry half of a release. The pipeline runs
  `bun install` between module publishes, which rewrites the tracked root
  `bun.lock` (tracked as of #534), so the first several modules published and the
  next one failed with `Working tree at modules/<module> has uncommitted changes`
  — naming a module that was clean, and sending the operator to inspect it. It
  presented as a random module failing, because which one it named depended only
  on publish order.

  The fix is the `-- .` pathspec. Both callers (`module publish` and the
  `git-hygiene` validator) already passed a module path and always meant
  per-module scoping — the function's own docstring said so.

  The existing tests asserted the argv `collectGitInfo` constructs rather than
  what it concluded, which is why they stayed green throughout. Replaced with a
  gate that drives the real git runner against a real checkout, mutation-checked:
  removing the pathspec turns it red.

- Updated dependencies [c8142dc]
  - @celilo/event-bus@0.1.10

## 0.16.1

### Patch Changes

- e8c7048: Answering a deploy question over a notification transport works again. The
  alert grammar was applied to every inbound reply before the token was resolved,
  so `<TOKEN> <value>` — the exact shape the page instructs — was read as a
  sentence and refused as `unrecognised`, and `parseInterviewAnswer` was never
  reachable. A deploy blocked on a phoned-out question could not be unblocked
  from the phone.

  The token is now resolved first and the grammar chosen from the delivery's
  kind, so an alert keeps its strict reading (`<token> resolve` still refuses)
  while a question takes everything after the token as the answer, verbatim. A
  question named with no value is reported as `needs_value` rather than
  `unrecognised`, and leaves its token usable.

## 0.16.0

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

### Patch Changes

- 7003687: Stop reporting an acknowledgement that did not happen.

  `pollInbound` incremented `report.acked` next to `acknowledgeAlert()` rather
  than observing its result. That call returns null when the alert a token names
  no longer exists, so a reply could report `1 acked` while every alert still read
  `ackedBy: null` — observed live on the fleet.

  A token whose target is gone is now reported as `stale_target` in `unheard`,
  counted as not acknowledged, and broadcasts nothing. The token is still
  consumed, so a dead target cannot leave it replayable.

- 7842933: Accept an acknowledgement the way people actually type it.

  The reply grammar accepted `<token> ack` but not `ack <token>`, so an operator
  who read "reply BPRJEH" and typed the natural "ack BPRJEH" had the verb parsed
  as the token, failed a length check, and went unacknowledged. Verified live: two
  real replies arrived and were both rejected as `unrecognised`.

  The ack verb may now lead, trail, or be absent; case never matters; and the
  token may be shortened to any prefix that is unambiguous among the deliveries
  live at that moment, so `ack bp` works when one alert is outstanding. An
  ambiguous prefix is refused as ambiguous rather than guessed at, and the sender
  check is unchanged.

- 52748b6: Make `auto_upgrade` and `upgrade_policy` settable on every module (#515).

  `module config set` validated keys against the module manifest's
  `variables.owns`, so a key no module declared could never be set. Nothing
  declares `upgrade_policy`, which made `always-safe` — the only control over
  unattended-upgrade risk — permanently unreachable: `pickUpgradePolicy()` could
  only ever read `undefined` and fall back to `by-semver`. `auto_upgrade` worked
  only because one module happened to declare it.

  These describe how celilo treats a module, not how the module configures
  itself, so they are now accepted on any module. Values are validated at set
  time rather than coerced at read time: both readers fail OPEN on an
  unrecognized value (`upgrade_policy` → `by-semver` → fast posture → no backup),
  so a typo would look like it took effect.

- Updated dependencies [f48c3bf]
  - @celilo/core@0.3.0

## 0.15.0

### Minor Changes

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

- dbd2a8b: Typecheck and test `modules/*/scripts/` in CI (#455).

  Module hook TypeScript was never typechecked and module tests never ran in CI,
  so three deploy-time crashes shipped as plain undefined identifiers — including
  signal's missing `rpcEndpoint` import, which the capability loader reported as
  "Module signal does not provide the notification capability" (#450).

  - `scripts/check-modules.sh` (`bun run check:modules`) installs each module's
    `scripts/` package, runs `tsc --noEmit` and `bun test`, and keeps going after
    a failure so one break can't mask the rest. Wired into `ci.yml` as a PR gate.
  - Each `modules/*/scripts/` gets a `tsconfig.json` extending
    `modules/tsconfig.scripts.base.json`. No `paths` mapping for
    `@celilo/capabilities`: it resolves from the module's own `package.json`, the
    same published copy the module bundles and runs on the fleet.
  - `checkTypeScriptBuild` looked for `tsconfig.json` and `node_modules` at the
    module root, where they have never lived, so `celilo module validate` only
    ever warned "add a tsconfig". It now reads `scripts/`.
  - `tsconfig.json` is excluded from packaged modules, alongside `*.test.ts`, in
    both packagers — it is a dev artifact and nothing on a target runs `tsc`.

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

- 93e08a4: Inbound polling now reports WHY a transport produced no replies.

  `makeReceiver` swallowed every error in a bare `catch {}` and returned null, so
  a transport whose read call was being refused reported the same "0 message(s)"
  as a transport nobody had replied on. The live signal-cli case was exactly that
  shape: the daemon refused celilo's `receive` call while every health check
  passed, and eight days of five-minute polls reported nothing wrong.

  `celilo alerts poll` now names transports that could not be read and the error
  they returned, and lists each message that was read and discarded with its
  reason (unknown sender, unknown token, wrong sender, ambiguous, unrecognised)
  instead of counting them silently.

- fba2776: Storage is sticky on redeploy: a container keeps the storage it was created on

  Regenerating an existing container's terraform used the SERVICE-level default
  storage rather than the storage the container actually lives on. When an
  operator changed the service default afterwards, a routine `module deploy`
  planned `~ storage = "local-lvm" -> "datacenter" # forces replacement` —
  destroy-and-recreate of a running container, refused by the create-only safety
  guard (correctly, but the plan should never have proposed it).

  `module generate` now reads the deployed storage from terraform state and keeps
  it, the same way ISS-0090 made node placement sticky. The service default still
  governs a FIRST create. Moving storage is a deliberate migration, never a side
  effect of a default drifting.

- 08f572b: Stream backup artifact encryption instead of buffering the whole thing in memory.

  Backing up a module of any real size was impossible. `createModuleBackup` read the
  envelope tar into a Buffer, converted it to a base64 string, encrypted that to a
  **hex** string, and `JSON.stringify`d the result — roughly 9x the artifact live in
  memory. forgejo (774 MB of artifacts) was OOM-killed on celilo-mgmt after its
  `on_backup` hook had already succeeded. The old path also had a ceiling no amount of
  RAM could raise: hex-of-base64 is 2.67 chars per input byte against a ~2^31 max
  string length, so it could not represent a tar over ~805 MB at all. Restore had the
  identical problem in reverse, so an artifact near the limit was unrestorable even if
  it had been written.

  Encryption now runs file-to-file through `createCipheriv` as a stream, in constant
  memory regardless of artifact size. Both intermediate encodings are gone, so an
  artifact is now slightly _smaller_ than its tar rather than 2.67x larger.

  The on-disk format changes (`magic | version | iv | ciphertext | GCM tag`).
  Artifacts written by earlier versions still restore — `decryptFileToFile`
  discriminates on the magic bytes and falls back to the old JSON envelope.

- 2043a21: Fix: an escalation policy assigned to a monitor now applies to alerts that are
  already firing.

  The policy was copied onto each alert when the alert was created, and the sweep
  resolved it from that copy — so `celilo escalation-policy assign` reported
  success but changed nothing for any alert already live, which is the only
  situation in which anyone runs it. A real check went 20 hours without paging
  anyone while the sweep kept reporting it unrouted. The policy is now read from
  the monitor on every sweep; `alerts.escalation_policy_id` is dropped.

  Alongside it, the state is now inspectable: the sweep names each unrouted alert
  and the monitor to assign to, `celilo monitor list` has a POLICY column, and
  `celilo alerts list --json` reports each alert's `monitor`, `escalationPolicy`,
  `escalationStep`, and `nextEscalationAt`.

- Updated dependencies [b6cd442]
- Updated dependencies [60fe695]
- Updated dependencies [b768111]
  - @celilo/event-bus@0.1.9
  - @celilo/core@0.2.0

## 0.14.4

### Patch Changes

- c1752db: Register public DNS by source-IP detection instead of a stored external IP

  `register_route` demanded a stored copy of caddy's external IP and threw
  "caddy has no known external IP" when it was missing. It was always missing:
  caddy produced a `public_ip` hook output that its manifest never declared, so
  the framework discarded it. A fleet whose public DNS was entirely correct could
  not register a new hostname (#464).

  The registrar already supported the fix. `RegisterHostRequest.ip` is optional and
  documented as "if omitted, the underlying provider uses the source IP of the DDNS
  request (Namecheap-style auto-detection)". Since the update leaves the fleet
  through the same SNAT that inbound traffic returns to, the observed source address
  is by construction the address the internet must dial — correct even when the
  external address changes, with nothing to store, refresh, or let go stale.

  - `PublicWebCredentials.externalIp` is removed, along with the guard that threw.
  - caddy and authentik no longer capture `externalIp` or return a `public_ip` that
    nothing declared and nothing consumed. Their `exposeService` calls are unchanged
    — the port forward was always the point.
  - authentik additionally gated its own DNS registration on `&& publicIp`, so an
    unknown external IP skipped the record silently. That gate is gone.

- Updated dependencies [c1752db]
  - @celilo/capabilities@0.9.1

## 0.14.3

### Patch Changes

- 1a06ac0: fix(alerting): stop reporting the management server as unreachable

  `machines_reachable` SSH-probed every machine including the local box at
  127.0.0.1, where celilo holds no key for itself — a permanently firing critical
  alert on an unsuppressible monitor. The probe now short-circuits for the local
  machine, and the logic lives in one place instead of two copies.

## 0.14.2

### Patch Changes

- 9447961: fix(alerting): report WHY a delivery failed, not just that it did

  `alerts sweep` counted failed deliveries without carrying the error. The
  transport is resolved lazily inside the send, so a capability that will not load
  leaves no record anywhere else — nothing reaches the transport's own logs. The
  sweep now prints the message per alert.

- 86b3547: fix(alerting): account for undelivered alerts instead of dropping them silently

  `alerts sweep` reported `0 notified` whether nothing needed sending, escalation
  declined, delivery failed, or no policy was assigned. The sweep now counts
  skips by reason and prints `failed`, `deferred` and `no-policy`, so a page that
  did not arrive can be diagnosed.

## 0.14.1

### Patch Changes

- 81bae0d: fix(zones): `secure-mgmt` is a real zone everywhere, and stops being re-listed by hand

  `NETWORK_ZONES` has six entries, but several hand-maintained copies of that list
  had only five — the exact failure its own comment warns about ("a hand-maintained
  runtime copy of this list silently dropped `secure-mgmt`").

  Two were user-visible:

  - `module show-zone` keyed its descriptions off a plain `Record<string, string>`
    that covered neither `internal` nor `secure-mgmt`, so both rendered as
    **"Unknown zone"** — reproduced on the live fleet. The map is now keyed by
    `NetworkZone`, making a future zone a compile error instead.
  - The exported `schemas/module-manifest.schema.json` — what validates every
    `modules/*/manifest.yml` in the editor and what the MCP dev server serves module
    authors — enumerated five zones, so a manifest declaring `secure-mgmt` was
    flagged as invalid even though zod accepted it.

  The rest removes the duplication rather than adding a sixth copy:

  - `capabilities/well-known.ts` declared its own independent `NetworkZone` union;
    it now re-exports the derived one.
  - `ipAllocations.zone` / `ipReservations.zone` shared a hand-written union, and
    `machine-pool.ts` cast to a _stale_ copy of it that was missing `secure-mgmt`
    (its comment claimed the only difference from `NetworkZone` was `external`).
    All three now use a derived `AllocatableZone = Exclude<NetworkZone, 'external'>`.
  - The manifest zod enum is `z.enum(NETWORK_ZONES)` rather than a literal list.

  Also fixes a pre-existing `bun run check:schema` failure: the checked-in JSON
  Schema had been hand-edited with a `pattern` and descriptions for
  `health_check.interval` that the generator could not reproduce, because that
  validation lives in a `.superRefine()` and only `.regex()` survives the export.
  The zod schema now carries both, so the generated file keeps the richer contract
  and the sync gate passes.

  Docs corrected to six zones: `CLAUDE.md`, `GLOSSARY.md`, `openspec/specs/network-zones`
  (the normative "SHALL be exactly one of"), `security-model`, `module-systems-addressing`,
  `well-known-capabilities`, `MODULE_DEVELOPMENT_GUIDE`, and both `VISION.md`s.
  Enumerations that deliberately name only the firewall-segmented subset
  (`dmz`/`app`/`secure`) were left alone.

## 0.14.0

### Minor Changes

- 9d70606: feat(alerting): schema, notification capability, and health_check interval

  Foundation for the alerting system (openspec/changes/add-alerting), groups 1–3.

  `@celilo/capabilities` — new `notification` capability contract
  (`send` required, `receive` optional; the absence of `receive` is the
  unidirectional flag). Registered in `CapabilityRegistry` /
  `KNOWN_CAPABILITY_NAMES` and `CAPABILITY_CONTRACT_VERSIONS` at `1.0.0`.
  Purely additive: no existing capability interface changed.

  `@celilo/cli` — nine new tables (`people`, `routes`, `escalation_policies`,
  `escalation_steps`, `monitors`, `monitor_runs`, `suppression_windows`,
  `alerts`, `notification_deliveries`) plus migration `0017_alerting.sql`, and
  an optional `hooks.health_check.interval` in the module manifest (the
  module's suggested monitoring cadence; the operator's monitor row wins).

  Additive and inert — with no monitors configured, nothing changes.

- e987a93: feat(alerting): monitors, escalation, delivery, and interviews over a transport

  Completes the alerting system (openspec/changes/add-alerting), groups 4–14.

  **Monitoring** — `celilo monitor add|list|run|enable|disable` watches a module's
  `health_check` hook or a built-in audit category. `celilo alerts sweep` runs on
  `timer.tick.5m` and is what makes alerting run by itself: run due monitors →
  promote past-grace alerts → re-evaluate suppression → flush quiet-hours
  deferrals → notify.

  **Alerts** — `celilo alerts list|ack|silence|resolve`, plus an observed-health
  column on `celilo module list` (healthy / failing(n) / suppressed / not
  observed). Resolution is by set difference against a SUCCESSFUL run; a run that
  could not _execute_ resolves nothing and raises a module-level alert instead.

  **People and escalation** — `celilo person`, `celilo route`,
  `celilo escalation-policy`. Quiet hours defer the message while the escalation
  clock keeps running, so a deferred page arrives when someone is reachable
  rather than being skipped. Suppression is derived from deployment topology and
  never configured.

  **Delivery** — `celilo alerts poll` reads replies off every bidirectional
  transport. celilo-mgr polls; nothing calls in, so the ack path never depends on
  the public HTTPS it may be paging about. An ack is broadcast to every other
  paged route, naming who took it.

  **Interviews over a transport** — the same send path, token table and inbound
  path carry deploy questions; only what `targetId` points at differs. A terminal
  responder wins when stdin is a TTY, and `secret.*` questions are refused
  outright rather than typed into a chat.

  Also registers the `notification` capability in the capability loader — without
  it, a deployed transport module reported "does not provide the notification
  capability" despite plainly providing it.

  Additive: with no monitors and no routes configured, nothing changes.

- 2ea146f: Add the `external_web` capability — off-fleet static publishing — and the
  `generic-cpanel-hosting-provider` module that implements it.

  `public_web` (caddy) serves sites celilo GOVERNS: it obtains TLS, registers
  public + split-horizon DNS, and opens firewall ingress. `external_web` is the
  other end of that axis: the host — a cPanel/SSH shared account, say — already
  owns its domain, DNS, TLS, and web server, and celilo can place FILES there and
  nothing else. The capability name carries the warning; the site is a leaf, not a
  fleet citizen.

  - `publishStaticSite({ path, sourceDir, hostname, spaFallback? })` mirrors the
    subset of `public_web` consumers actually call, so a content module targets
    either provider with `capabilities.external_web ?? capabilities.public_web`
    and no other change. Publishing to `/` is rejected — the document root holds
    the host's own site. Authoritative like `public_web` (#328): the publish GETs
    the route afterwards and throws unless it serves.
  - `remote.ts` gains optional `user` / `port` / `identityFile` on `RemoteTarget`
    (defaults keep every existing call byte-identical) plus
    `installAuthorizedKey`, a one-time `ssh-copy-id` bootstrap that takes the
    account password through the child ENV — never a command string — so no
    `sshpass` dependency and no password in logs. `RunOptions` gains `env`.
  - `@celilo/cli` registers `external_web` in `CAPABILITY_MODULE_MAP`; it loads
    through the existing module-owned path like `dns_registrar`, with no
    framework special-casing.

- bb36bd3: Add trusted-source registration to the firewall capability, and compose
  `trustedSubnets` instead of deriving it from a single origin.

  A firewall provider may now implement an optional
  `registerTrustedSource` / `withdrawTrustedSource` / `listTrustedSources` trio,
  letting a module declare "my subnet reaches the managed zones" — a thing no port
  forward can express. `iptables` implements it; `greenwave` deliberately does not,
  and its absence is detectable (`supportsTrustedSources`) and loud
  (`requireTrustedSources` throws, naming the provider and the subnet). A silent
  no-op is prohibited by the contract: a discarded registration yields
  infrastructure that believes it has reach it does not have.

  celilo-side, registrations land in a new `trusted_sources` registry (migration
  `0016`) and are merged with the derived control-plane subnet and a new
  `firewall.trusted_subnets` operator override. With nothing registered and no
  override, the rendered ruleset is byte-identical to before.

  **Publishing note (ISS-0104).** This is a `@celilo/capabilities` API change, and a
  module runs the capability code it BUNDLES, not the one the management install
  has. So every consuming module must be republished against the new version, and
  each `modules/*/scripts/package.json` pin bumped to match — `iptables` most of
  all, since it is the provider that implements the new methods. The publish
  preflight's bundled-dep gate will flag a mismatch; do not wave it through with
  `--allow-stale`.

  Also adds the `network.vpn.subnet` system-config key — which technitium has
  derived from since #275 but which was not settable — and a `trusted_sources`
  audit category reporting reach granted on a firewall to a network celilo does
  not recognise, rather than removing it silently at the next converge.

### Patch Changes

- ef65031: Remove the dead derived-value persistence block in `templates/generator.ts`.

  `buildResolutionContext` runs first (`generator.ts:848`) and already writes
  derived variables at `variables/context.ts:683`, so the insert-only block that
  followed could never fire — its `if (!existing)` guard was always false. It read
  as a second, competing persistence policy while being unreachable, which is the
  kind of code that misleads the next reader into thinking there are two writers to
  reason about. The single write now lives only in `context.ts`.

  No behavior change. See `openspec/changes/derived-value-recomputation` for the
  plan to remove that remaining write too.

- 55d54b6: fix(alerting): the notification transport now deploys on aarch64

  signal-cli depends on libsignal-client, whose published JAR bundles natives for
  linux-x86_64, macOS and Windows — but not linux-aarch64. On an ARM host the
  daemon died at startup with "Missing required native library dependency", so
  the alerting transport had nowhere to run in an all-ARM fleet.

  We now build that native ourselves. The recipe lives with the module
  (`modules/signal/build/`), runs during `cele2e build-infra` and produces a
  `libsignal-jni` .deb served from our own apt repo; the role installs it on
  aarch64 hosts only, since x86_64 uses the JAR's own native. Upstream's build
  script already supported the target — they simply do not publish the artifact.

  Alongside it, three fixes the e2e surfaced:

  - hooks read the daemon address from `systems[]`, not `config.target_ip` —
    the latter is silently `undefined` in a hook, so every check dialled
    "http://undefined:8080" and reported the transport unreachable;
  - a never-linked device is DEGRADED, not unhealthy — it is the expected state
    of a fresh install awaiting the QR scan, and failing it made every first
    deploy look broken. A REVOKED link stays a failure, which is the case worth
    paging for;
  - an interview question whose delivery fails no longer leaves a record
    claiming it was asked. That record suppressed every retry, so a deploy would
    wait forever on a question nobody received, and nothing was reported.

- Updated dependencies [9d70606]
- Updated dependencies [2ea146f]
- Updated dependencies [bb36bd3]
  - @celilo/capabilities@0.9.0

## 0.13.3

### Patch Changes

- bbece31: Skip SSH-key materialization for the local management box in module-deploy, so
  celilo-mgmt can complete a self-deploy. Adds a shared `LOCAL_MACHINE_IP` constant
  used by all three call sites that decide local-vs-remote.

## 0.13.2

### Patch Changes

- f40c084: Add `network.secure-mgmt.{subnet,gateway,vlan}` to the system config schema. The
  zone was added everywhere except the one place its subnet could be recorded, so
  `celilo system config set network.secure-mgmt.subnet` was rejected as an invalid
  key — blocking the control-plane network from being registered at all.

## 0.13.1

### Patch Changes

- 486f01f: Write consumer `@celilo/*` pins during the version phase from workspace versions,
  so the release publish never dirties the tree it is about to publish from (#399).
  Adds a no-downgrade guard so the publish-phase pass cannot walk newer pins back.

## 0.13.0

### Minor Changes

- e50ff32: feat(zones): recognize celilo's control-plane network (`secure-mgmt`)

  `trustedSubnets` — what lets celilo reach every segmented tier through a
  default-DROP FORWARD chain — was hardcoded to `network.internal.subnet`, assuming
  the management server lives on the internal LAN. When it doesn't, celilo's own
  control plane is trusted by nothing and its network is absent from the internal
  resolver's split-horizon views, so internal names resolve publicly and can't be
  hairpinned.

  Adds `secure-mgmt` to the zone taxonomy (a placement zone and the control-plane
  tier, outside the dmz→app→secure data-plane chain) and derives trusted sources
  from where `celilo-mgmt` is actually deployed. Absent information falls back to
  today's behaviour, so existing installs are unchanged.

### Patch Changes

- a8e9d5f: Aspect fan-out reaches the management box over Ansible's local connection.

  celilo registers itself in the machine pool as `root@127.0.0.1` with no SSH key,
  because Ansible reaches it locally. The aspect fan-out built its inventory
  without the `local` flag the module-deploy path sets, so it tried to SSH to
  itself with a 0-byte key file and the host went UNREACHABLE. writeTemporarySshKey
  now refuses to write an empty key instead of deferring the failure to ssh.

## 0.12.1

### Patch Changes

- 740980e: fix: republish with resolved @celilo/\* dependency specs

  @celilo/cli@0.12.0 was published by `changeset publish`, which shells out to
  `npm publish`. npm does not understand bun workspaces, so the tarball shipped
  `"@celilo/capabilities": "workspace:^"` and friends verbatim, making the package
  uninstallable — the .deb postinst's `bun add @celilo/cli@0.12.0` failed with
  "@celilo/capabilities@workspace:^ failed to resolve" and left dpkg in `iF` on
  celilo-mgr.

  The code in 0.12.0 is fine; only its published metadata is wrong. 0.12.0 cannot
  be unpublished after 72h, so this republishes the same code as 0.12.1 through
  `bun publish`, which rewrites the specs correctly.

## 0.12.0

### Minor Changes

- 4c4ace4: Modules never hand-build SSH: remote-ops primitives + firewall converge & default-DROP

  `@celilo/capabilities` (minor — additive): the remote-ops primitive set is the
  sanctioned way module hooks touch machines (probe / serviceCtl / runAppCommand /
  runAppCommandWithSecret / streamBackup / streamRestore / applyRenderedConfig /
  tailLog / grepLog / waitFor), plus the port-forward registry types. New exports,
  no breaking changes.

  `@celilo/cli` (minor): the iptables firewall is rebuilt onto a converge model —
  a shared-core `port_forwards` registry (new table + migration) rendered to a
  complete ruleset and applied atomically, with a grown-up default-DROP FORWARD
  posture. Plus the recurrence gate that fails if hand-built SSH returns to a
  module script.

  Bump levels are a proposal for release review.

- 1ae196c: fix(public_web): keep caddy's config honest across consumer remove + provider redeploy

  Removing a module that owned web routes deleted its `web_routes` rows through the
  FK cascade on `modules.id` and emitted no `public_web.routes_changed`, so the
  provider never reconciled: the rendered Caddyfile kept a site block for a module
  that no longer existed and `/srv/www/<slug>` was orphaned. Only 4 of 20 modules
  define an `on_uninstall` that calls `unregister_routes`, so every other consumer
  (celilo-website, celilo-registry, celilo-apt-repo, celilo-mgmt) hit this.

  Removal now runs a framework-owned cleanup step for every module —
  delete rows, reclaim the static asset roots, emit the reconcile — so it can't be
  forgotten by the next consumer. Modules with their own teardown still win; the
  step no-ops when they've already cleared the rows.

  The mirror-image bug: removing and redeploying the provider destroyed `/srv/www`
  while the consumers' route rows survived, so the rebuilt caddy rendered
  `root * /srv/www/<slug>` for directories that were gone and every site 404'd until
  an operator redeployed each consumer by hand. A provider deploy now re-runs
  `on_install` for every static-route consumer.

  Also: `generateCaddyfile` / `reconcileCaddyfile` no longer throw on an empty
  hostname set. Removing the last route is a legitimate state; throwing left the
  STALE Caddyfile live, so the "removed" site kept serving.

  New e2e coverage in `modules/caddy/e2e/` drives all of it against three
  independent routes, backed by two new test-only site modules (`hello-foo`,
  `hello-bar`).

  The companion harness DNS-portability fix ships in `@celilo/e2e`, which is on
  the changesets `ignore` list and so is versioned by hand — its bump is a
  separate commit, not this changeset. (The simulator's resolver and Squid
  hardcoded 8.8.8.8/1.1.1.1 for the "everything else → real internet" escape
  hatch, which made the whole suite unrunnable on any network that blocks direct
  UDP/53 to public resolvers; both now forward to Docker's per-container resolver
  at 127.0.0.11, which relays to the host.)

### Patch Changes

- d35ca3d: fix(release): derive the @celilo/\* package graph instead of hand-listing it

  Replaces the hand-maintained package lists (which drifted apart and turned
  npm-consumer-smoke red for days when @celilo/core was forgotten) with a single
  derived source of truth, scripts/workspace-graph.ts. See
  apps/celilo/designs/WORKSPACE_PACKAGE_GRAPH.md.

  - @celilo/e2e: the e2e packer and build.ts now derive the install closure from
    the live workspace, so a new @celilo/\* package or dep edge can't be silently
    omitted from the npm simulator (@celilo/core is now staged for consumers). The
    pin-rewriter throws on an unknown workspace: dep instead of skipping it.
  - @celilo/cli: the publish driver derives its publishable set (all non-private
    @celilo/\* packages) rather than a 5-entry hardcoded list, so @celilo/core,
    @celilo/mcp, and @celilo/visualizer are no longer invisible to it.

  Also: a ci.yml sync gate that fails the instant the closure literal drifts from
  the derivation, a workflow-trigger-path staleness lint, and changeset-named-package
  validation. `@celilo/e2e` stays ignore-listed in `.changeset/config.json`
  (released manually via the `chore(e2e): release 0.9.x` flow — too large for npm,
  ISS-0047), so its packer changes above ship with the next manual e2e release, not
  a changeset version bump.

- Updated dependencies [4c4ace4]
- Updated dependencies [1ae196c]
  - @celilo/capabilities@0.7.0

## 0.8.1

### Patch Changes

- Republish of 0.8.0 with resolved dependency ranges. 0.8.0 was published via `changeset publish` (which uses `npm publish`) instead of `bun run publish`/`bun publish`, so its `@celilo/*` deps shipped as literal `workspace:^` and failed to install outside the monorepo. 0.8.0 is deprecated on npm. Same code as 0.8.0 (the module versioning engine).

## 0.8.0

### Minor Changes

- 485380e: Module versioning engine (ISS-0151 / openspec/changes/module-version-semantics/proposal.md): `manifest.yml#version` becomes the sourced payload version, with `+N` as the recipe revision and the capability contract staying in `provides`.

  - New optional manifest field `version_source: { kind: pin | changeset | recipe }` (default behaviour unchanged when absent).
  - New `celilo module version` — stamps a changeset-kind module's version into `manifest.yml` from module-id-keyed `.changeset/*.md`, writes a CHANGELOG, consumes the changesets.
  - New `celilo module changeset` — authors a module-id-keyed changeset (the celilo stand-in for `changeset add`).
  - `celilo module check` and `celilo module publish` now skip the source-after-manifest stale gate for `changeset`/`pin` modules (ordered by `+N` / checked against the upstream pin), while keeping it for hand-maintained `recipe`/unset modules.
