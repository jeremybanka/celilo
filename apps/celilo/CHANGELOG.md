# @celilo/cli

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
