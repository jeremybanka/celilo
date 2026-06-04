# public_web — provider-owned reconcile from web_routes (ISS-0035 + ISS-0032)

## Status

**Approved** (operator ✅, 2026-06-04; Decisions 1–4 accepted as recommended).
Cleans the `public_web` capability so it
holds zero provider-specific code (ISS-0035), then rebases the caddy
source-of-truth fix on the clean base (ISS-0032). Plan validated against the
codebase; decisions for the operator in §Decisions. Companion to
[[v2/INTERNAL_DNS_SPLIT_HORIZON_RECONCILE.md]] (the same reconcile pattern, for
the internal-DNS dimension) and [[v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md]] (the
event→hook machinery the signal rides on).

## Problem

`@celilo/capabilities` is the provider-AGNOSTIC contract layer every module
imports. `public_web` is a capability: caddy *provides* it today; nginx/traefik
could. But `packages/capabilities/src/public-web.ts` embeds caddy-specific
**code** — Caddyfile syntax (`generateCaddyfile` + block generators) AND
deployment (`regenerateAndDeploy`: `ssh root@caddy`, `/etc/caddy/Caddyfile`,
`caddy adapt`, admin API `:2019`, `caddy:caddy`, `/srv/www/<slug>`). So
`public_web` *is* caddy: no seam for another proxy, and a consumer that calls
`register_route` silently SSHes the caddy box from its own hook. An audit
(2026-06-04) confirms the leak is **concentrated** in this one file — the
orchestrator (`apps/celilo/src`) is clean (dynamic `publicWebProviders[0]`
lookup; remaining caddy mentions are CLI help / fixtures / comments). A
semantic check (not just name-grep) of the OTHER capability files confirms they
already follow the correct pattern — `idp.ts`, `firewall.ts`, `dns-internal.ts`,
`dns-registrar.ts` are small abstract contracts (47–97 lines) with zero
exec/SSH/paths/binaries; the provider names appear only in docstrings that
document the impl living in the module (`idp.ts:9` even points to authentik's
`createIdp()` in `modules/authentik`). `public-web.ts` is the SOLE anomaly.

This blocks ISS-0032. The caddy outage there — a `module deploy caddy` re-runs
`setup-network`, which calls `generateCaddyfile([], { config.hostnames })` with
ZERO routes, clobbering every site to a placeholder — can't be fixed cleanly
while the route→Caddyfile logic lives half in the capability (consumer-driven,
correct: real routes) and half in caddy's own hook (deploy-driven, broken:
empty `[]`). Two writers, two behaviors. The fix is **one** caddy-owned
reconcile that reads `web_routes`.

## Why this differs from the internal-DNS reconcile

ISS-0029 solved the same "reconcile the full desired set from `web_routes`"
problem for internal DNS by extending the BACKEND `dns-provider-backfill.ts`,
because it calls the **abstract** `dns_internal.registerRecord` — no provider
specifics, so the backend is the right home. The public path is different:
turning `web_routes` into a running config means rendering a **Caddyfile** and
reloading caddy — irreducibly provider-specific. So the reconcile must live in
the **caddy module**, not the backend (moving it to the backend would be the
same abstraction break, just in a different room — see ISS-0035 §why-bad).

## Design

Two layers, cleanly split:

### 1. `public_web` capability → purely abstract (`@celilo/capabilities`)

`register_route` / `publishStaticSite` do exactly three things, all
provider-agnostic:

1. **Validate** the request (hostname is served, hostname resolves in a managed
   zone, path doesn't collide) — unchanged.
2. **Record** intent in celilo's durable state: `routeOps.upsertRoute(...)`
   into `web_routes` (and the static-site store) — unchanged, already clean.
3. **Signal** the provider to reconcile: emit `public_web.routes_changed` on the
   bus. **No Caddyfile, no SSH, no `/etc/caddy`, no `/srv/www`.**

Everything from §violations (`generateCaddyfile`, the block generators,
`CaddyfileConfig`, `regenerateAndDeploy`, the static-site path/`chown`) is
**deleted from `public-web.ts`** and moves to `modules/caddy`.

### 2. caddy module → owns one reconcile (`modules/caddy`)

A single reconcile function — "read `web_routes` (∪ `extra_hostnames`) → render
the Caddyfile → ship + reload" — is the ONLY place that knows caddy. It is
driven from two triggers, both running the same code:

- **caddy's own deploy** (`on_install` / `setup-network`) — calls reconcile.
  This replaces today's `generateCaddyfile([], …)`; the empty-`[]` bug is gone
  because reconcile reads the real routes.
- **a route change** — caddy's manifest declares a subscription, exactly like
  technitium/knot already do for `system.created.*`:

  ```yaml
  # modules/caddy/manifest.yml
  subscriptions:
    - name: reconcile-web-routes
      pattern: public_web.routes_changed
      hook: reconcile_routes
      max_attempts: 3
      timeout_ms: 60000
  ```

  The dispatcher runs caddy's `reconcile_routes` hook (via the existing
  `events run-hook` path). Same reconcile body.

"Same path for deploy and route-change" is the load-bearing property — the two
can't diverge, exactly as ISS-0029 made backfill and live share
`registerRecord`.

### The one framework change: a provider sees its own capability's data

`routeOps` (read `web_routes`) is injected today only into a **consumer's**
`public_web` capability (`capability-loader.ts` `buildRouteOps` →
`createPublicWeb`). caddy *provides* `public_web`, so its own hooks don't get
it. The reconcile hook needs `routeOps` (read routes) + caddy's host (to ship)
+ caddy's config (email/acmeCa/`extra_hostnames`).

Good news on the host: `runNamedHook` already builds `systems`
(`getModuleSystems`) + `capabilities` for any hook, including subscription-
triggered ones — so the host IP is there. The gap is `routeOps`. Proposal:
**inject a read-only routes view into the PROVIDER of a capability's own
hooks** — symmetric with how consumers get it. (Decision 1 picks the exact
shape.)

### config.hostnames → `extra_hostnames` (ISS-0032, Decision 2: keep route-less)

The served-hostname set becomes `distinct(web_routes.hostname) ∪ extra_hostnames`,
computed at reconcile time. `extra_hostnames` is a small explicit caddy config
list for hostnames served with **no** route behind them (a landing page / a
cert pre-warm — the operator confirmed these are a real need). The full
denormalized `config.hostnames` mirror is eliminated; no dual-write drift. DNS +
ACME + the Caddyfile all read the SAME derived set.

## Phased build

0. **`extra_hostnames` + reconcile core in `modules/caddy`.** Move
   `generateCaddyfile` + block generators + the Caddyfile-ship/reload out of
   `public-web.ts` into a caddy module file. Pure-function unit tests on the
   generator (place no longer in the shared package).
1. **Provider self-routes injection** (framework). The smallest change that
   gives caddy's hooks a read-only `web_routes` view (Decision 1). Unit test.
2. **`reconcile_routes` hook + subscription.** caddy manifest subscription on
   `public_web.routes_changed`; `on_install`/`setup-network` calls the same
   reconcile; reconcile derives hostnames from routes ∪ extras.
3. **`public_web` goes abstract.** Strip caddy code from `public-web.ts`;
   `register_route`/`publishStaticSite` become validate + upsert + emit
   `public_web.routes_changed`. Update the internal-DNS register (today inline
   at public-web.ts:771) — it's an abstract `dns_internal` call, so it can stay,
   or move to the caddy reconcile (Decision 3).
4. **Recurrence gate.** (a) CLAUDE.md rule: no provider/module-specific code in
   `@celilo/capabilities` (capabilities are abstract; providers implement them).
   (b) A test that scans `packages/capabilities/src` for known provider/module
   names in code, with a doc-comment/allow-list exclusion.
5. **ISS-0032 e2e goes green.** The stage-7 redeploy-clobber test
   (`celilo-apt-deploy.test.ts`, currently held uncommitted + RED) now passes;
   commit it with the fix. `cele2e build-infra` required (modules/caddy +
   @celilo/capabilities change).

## Decisions for the operator

1. **Provider self-routes injection shape (load-bearing).** How does caddy's
   own hook get a read-only `web_routes` view?
   - (a) Inject `routeOps` (or a read-only subset: `getAllRoutes()`) into the
     hooks of a module that PROVIDES `public_web` — symmetric with consumers.
   - (b) A generic "this module's served routes" context field, populated by the
     framework for any provider of a route-bearing capability.
   - (c) Pass the route list as `hook_inputs` resolved at dispatch time.
   **Decided: (a)** — least new surface, mirrors the existing consumer path.

2. **Event granularity.** `public_web.routes_changed` as a coarse "something
   changed, re-read the table" signal (reconcile reads the whole table anyway,
   like the DNS backfill) vs. a payload naming the changed hostname.
   **Decided: coarse** — simpler, and reconcile is idempotent over the full set.

3. **Where the per-route internal-DNS register lives.** Today
   `register_route` also calls `dns_internal.registerRecord` inline
   (public-web.ts:771, abstract — not a violation). Keep it in the capability
   (it's provider-agnostic), or fold it into caddy's reconcile for a single
   "make the world match `web_routes`" pass? Note the ISS-0029 reconcile already
   backfills web-route internal DNS from the backend — risk of three writers.
   **Recommend: keep the abstract call in the capability for now; reconcile the
   internal-DNS writers as an ISS-0029 follow-up** (out of scope here).
   **Decided: keep the abstract call in the capability; reconcile DNS writers later.**

4. **`setup-network` fate.** Does `on_install` BECOME `reconcile_routes`, or
   call a shared `reconcile()` it imports? **Recommend a shared `reconcile()`**
   that both `on_install` and the subscription hook call — keeps the firewall/
   ACME-wait steps (deploy-only) separate from the route render (both triggers).
   **Decided: shared `reconcile()` called by both `on_install` and the subscription.**

## Related

- ISS-0035 (this cleanup), ISS-0032 (the caddy source-of-truth fix this unblocks).
- [[v2/INTERNAL_DNS_SPLIT_HORIZON_RECONCILE.md]] (ISS-0029 — the reconcile
  precedent; flagged the same dual-source contradiction).
- [[v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md]] (the event→hook subscription machinery).
