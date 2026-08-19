# @celilo/capabilities

## 2.2.0

### Minor Changes

- 70d5568: Add `list_peers` and `reconcile_peers` to `HOOK_NAMES`, with their contract and
  manifest-schema entries. Additive: two new optional hook names modules may
  declare. Unblocks celilo#929 (report what a tunnel actually carries) and
  celilo#934 (converge it on a timer).
- 02b602c: `waitFor` accepts a `timeoutMs` wall-clock budget alongside `attempts`.

  A poll whose per-iteration cost varies — one SSH round trip per pending item,
  say — makes `attempts × intervalMs` a poor proxy for elapsed time, and
  overrunning can trip a hook's idle-timeout. With `timeoutMs` set the deadline is
  the budget and the attempt cap stops being the binding constraint unless the
  caller sets one. The deadline is checked after each poll, so a caller with an
  already-spent budget still gets one real check rather than reporting a timeout
  it never measured.

  Unlocks converting caddy's hand-rolled ACME cert poll
  (`modules/caddy/scripts/setup-network.ts`) to the primitive — that conversion
  follows once this version is published, since modules run their bundled copy
  (celilo#173).

### Patch Changes

- 09ed204: `HookDefinition` drops the dead `inputs?: string[]` / `outputs?: string[]` fields.

  Hook inputs and outputs moved to the contract registry
  (`apps/celilo/src/manifest/contracts/v1.ts`, keyed by `celilo_contract`) and the
  executor resolves the signature at runtime; this declaration kept the fields
  afterwards. No manifest in the repo sets either, and the only fields read off a
  `HookDefinition` are `script` and `timeout`.

  Patch rather than major despite being a type removal: the fields are optional
  and provably unread, so no consumer can be setting one — and removing them is
  what let `apps/celilo/src/hooks/types.ts` stop declaring its own second copy of
  `HookDefinition`, `HookLogger` and `HookContext`.

## 2.1.0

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

## 2.0.0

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

- df52b5e: The four hand-maintained hook-name lists become one (celilo#821).

  `HOOK_NAMES` in `@celilo/capabilities` is now the only place a lifecycle hook
  name is written. `HookName` derives from it, celilo's copy re-exports it, the
  contract signature table is keyed by it, and the manifest schema's `hooks` block
  declares `satisfies Record<HookName, …>` — so adding a name to some lists and
  not others is a type error rather than a silent divergence.

  Fixes the one real drift: `reconcile_routes` was missing from celilo's `HookName`,
  so caddy's public_web reconcile hook was a hook half the codebase did not believe
  in.

## 1.5.0

### Minor Changes

- 682b18e: A capability factory is now told which module is calling it.

  `CapabilityFactoryContext` gains `consumerModuleId`, and the loader passes it.
  `createPublicWeb` has always received this; a `defineCapabilityFunction` factory
  did not, so a module-provided capability was structurally unable to scope state
  to its caller or offer an `unregisterRoutes()`-style method at all.

## 1.4.0

### Minor Changes

- 4c61166: Add the `private_web` capability contract — HTTP ingress served to the fleet and
  not to the public internet, with an internally-issued certificate whose CA a
  consumer can obtain and bundle.

  A sibling of `public_web` rather than a flag on it: `public_web` treats an
  unreachable route as a deploy failure and publishes a public record to prevent
  one, so a `private: true` option would invert its central invariant. The request
  types are `public_web`'s own, so a consumer can write
  `private_web ?? public_web` and call through the union without branching.

  Contract only. The `caddy-internal` provider follows separately — a module
  resolves `@celilo/capabilities` from its own bundled copy (celilo#173), so a
  provider cannot typecheck against a capability that is not on the registry yet.

- 1ea31fa: Add the `reconcile_clients` lifecycle hook name.

  A module can now declare a hook that reconciles the clients a self-service app
  has enrolled against what a VPN provider actually carries. A hook rather than a
  bus `handler` subscription because it needs capability injection — a handler
  gets none, and this must call `control_plane_vpn`.

  Name only: no module declares it yet, and the executor already dispatches any
  declared hook generically.

## 1.3.0

### Minor Changes

- b299127: Add the `control_plane_vpn` capability contract — how a module registers and
  revokes clients on the control-plane VPN, and reads the endpoint, server public
  key and client address pool a client configuration needs.

  Contract only. The `wireguard` provider follows separately: a module resolves
  `@celilo/capabilities` from its own bundled copy (celilo#173), so a provider
  cannot typecheck against a capability that is not on the registry yet.

- 04f1265: Add `isInSubnet` — prefix-aware IPv4 containment, usable from module scripts.

  celilo's IPAM copy parsed the prefix and then ignored it, comparing three
  octets, so it was correct for `/24` and wrong in both directions for anything
  else (celilo#809). IPAM now re-exports this one rather than carrying its own.

## 1.2.0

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

## 1.1.0

### Minor Changes

- b9f1be8: Add the shared address classifier: `isPubliclyRoutable`, `parseIpv4` and one
  `subnetContains`. RFC 6598 carrier-grade NAT is no longer treated as publicly
  routable, so an address the caller cannot be reached at can never be selected as
  a firewall's external edge. The two other CIDR containment implementations — the
  backend's `ipInSubnet`, which mishandled `/0`, and the e2e harness's `inCidr` —
  are deleted rather than aliased.

## 1.0.1

### Patch Changes

- 2d96541: `.celilo-prev` now records the render that was just applied, not the one it replaced.

  `applyRenderedConfig` retained the file it REPLACED, so the record a whole-file
  converge uses to tell "I am removing a rule I rendered" from "I do not recognise
  this, do not touch it" was always one generation stale. A rule authored by render
  N was absent from the baseline at render N+1.

  The firewall converge attributes removals with `attributable = removals ∩ previous`,
  so withdrawing a rule celilo itself had just rendered read as foreign state and the
  converge REFUSED. `unexposeService` swallowed the refusal and continued — so
  removing any module left its DNAT rules in place, and its firewall hole open.

  Verified on a live firewall: with the fix, uninstalling caddy logs
  "Removed 6 rule(s) celilo previously rendered and no longer does" and the
  PREROUTING chain comes back empty.

## 1.0.0

### Major Changes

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

## 0.11.0

### Minor Changes

- 5f6a79d: source_forge: support all four Forgejo runner registration scopes

  `SourceForgeScope` widens from `'org' | 'repo'` to
  `'instance' | 'org' | 'user' | 'repo'`, matching what Forgejo actually offers.
  These four form a tree, not a ladder: `org` and `user` are **siblings**, so an
  org-scoped runner is invisible to a repo in a user namespace and vice versa.
  Only `instance` spans both.

  That sibling relationship is celilo#627 — a runner scoped to the `celilo` org
  could never claim jobs in `forgejo-admin/*`, and the run sat in `waiting`
  forever with no error anywhere. Nothing in the type system could express the
  fix, because the scopes that span owners were not in the union.

  Adds `buildRunnerTokenRequest()` and `describeRunnerScope()`, which validate a
  runner module's scope configuration at the boundary and render what a request
  actually covers. The rules they enforce are relational — `instance` takes no
  owner, `repo` requires one, a stray `repo` on `org` scope is an error rather
  than something to ignore — so a manifest `pattern` cannot express them. They
  live here rather than in either runner module because `forgejo-runner` and
  `forgejo-builder` configure registration identically and have drifted before;
  a rule enforced in one and not the other produces a runner registered at the
  wrong level, which fails silently rather than loudly.

  Backward compatible: `scope` still defaults to `org`, and `owner` becoming
  optional only admits `instance`, which rejects an owner outright.

## 0.10.0

### Minor Changes

- f526a98: `applyRenderedConfig` retains the file it replaced as `<path>.celilo-prev` instead of deleting the backup on success.

  A caller that renders a COMPLETE config — the firewall's whole iptables table — cannot otherwise tell a removal that follows from a registry change from one it never authored. Keeping the replaced file makes that exact set algebra rather than a heuristic, and costs one `mv` on a path that already wrote the backup.

  Consumers see no API change. Modules must be republished to pick it up: a module runs the capability code it bundles (ISS-0104), so shipping only the `iptables` module leaves its pre-apply diff with no baseline.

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

## 0.9.1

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

## 0.9.0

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

## 0.7.1

### Patch Changes

- bbfc4c6: register_route: treat every hostname the provider already serves as
  already-registered, not just the first one.

  The public A-record guard compared against `defaultHostname` (`hostnames[0]`),
  so the 2nd..Nth configured hostname was mistaken for a brand-new one. A route on
  `celilo.computer` failed with "caddy has no known external IP" purely because
  another domain sorted first -- though the hostname was already served, already
  public, and already holding a valid certificate. A hostname outside the
  configured set still fails loudly.

## 0.7.0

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
