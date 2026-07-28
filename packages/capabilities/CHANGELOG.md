# @celilo/capabilities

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
