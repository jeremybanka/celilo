# @celilo/cli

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
