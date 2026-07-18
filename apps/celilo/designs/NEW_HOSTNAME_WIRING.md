# New-Hostname Wiring — publishing on a new hostname must reach clients, or fail loudly

> **Status:** Design DECIDED (ce-s23; Forgejo #328). Ready to implement.
> Investigation was read-only — nothing on the live fleet was mutated.
>
> **Scope note:** this design started as a combined #328 + #329 effort. During
> investigation the #329 premise ("two `dns_internal` providers deployed") was
> **disproven against the live fleet** (a single provider, technitium, is
> deployed), and its evidence turned out to be tainted by a **separate** bug —
> celilo-mgr resolving via public `1.1.1.1` instead of the internal resolver
> (now **#331**). #329's real cause is unconfirmed and needs a live reproduction,
> so it is **split back out** (stays open, blocked on repro). **This doc covers
> #328 only** — wiring a new *public* hostname.

## 1. Context

A module that publishes a web site on its **own new public hostname** (e.g.
`nexus.lunacycle.net`, a hostless static-site module mirroring `celilo-website`)
deploys and is *served* internally, but is **unreachable publicly**: no public
DNS record, no ACME cert. `https://<host>/` times out and the deploy's health
check fails. The operator had to hand-edit caddy's `hostnames` config and re-run
`caddy on_install` to make it reachable — this should be automatic.

**Threat/reliability frame:** *deploying on a new hostname should wire the full
public path to reach clients from a single `celilo module deploy` — or fail
loudly.* "Served but silently not reachable" is the anti-pattern.

## 2. Current state (grounded in code)

- `public_web.register_route` (`packages/capabilities/src/public-web.ts:686-791`,
  under `publishStaticSite` / `registerReverseProxy`) does three things for a new
  hostname: upsert `web_routes`, `await onRoutesChanged()` to reconcile Caddy, and
  a **best-effort internal** `dns_internal.registerRecord` (`:759-785`, wrapped in
  try/catch, failure logged as a warning, and **skipped entirely** when
  `internalDnsIp` is falsy). It **never** calls `dns_registrar` (public DNS) or
  `firewall` (DNAT). It validates only that the hostname falls under a
  registrar-managed *zone* (`:708-721`) — a structural check, not a publish. The
  `public_web` contract promises "serve," not "expose"; there is no expose method.
- The **public** path lives **only** in caddy's `on_install`
  (`modules/caddy/scripts/setup-network.ts:236-278`): one `firewall.exposeService`
  for ports 80/443, then a loop calling `dns_registrar.registerHost({ fqdn, ip:
  externalIp })`. The `routes_changed` subscription handler
  (`modules/caddy/scripts/reconcile-routes.ts`, `requires: []`) that fires when a
  consumer adds a route **only re-renders the Caddyfile** — it touches neither
  `firewall` nor `dns_registrar`.
- **Net:** a hostname a consumer introduces *after* caddy install is served (its
  Caddyfile block exists, Caddy attempts ACME) but never gets a public DNS record
  → the cert can't validate → health check fails. ISS-0035 made `web_routes` the
  source of truth for *serving* but left the *public path* with no owner on the
  route path.

**Key simplifier:** `firewall.exposeService` opens 80/443 on the ingress
**once**; every hostname resolves to the same firewall external IP and hits the
same `:443` DNAT — Caddy routes by `Host` header. **A new hostname needs no new
DNAT.** The only missing per-hostname step is the **public A record**:
`dns_registrar.registerHost({ fqdn, ip: <firewall externalIp> })`.

## 3. Decisions

### D1 — `public_web` owns public-hostname wiring

`public_web` (specifically `register_route`, and therefore `publishStaticSite` /
`registerReverseProxy`) owns making a route's hostname **publicly reachable**,
just as it already owns making it internally resolvable. When a route is
registered for a hostname that isn't yet publicly wired, `register_route`
registers the **public A record** via `dns_registrar.registerHost({ fqdn, ip:
<firewall externalIp> })`, **idempotently** (overwriting a stale/placeholder
record such as the observed `1.2.3.4`). This extends ISS-0035's "`web_routes` is
the source of truth" from the serving path to the public path — symmetric with
the internal `dns_internal.registerRecord` it already performs.

- **No new DNAT** per hostname — the shared `:443` ingress already exists (caddy
  opened it at install). `register_route` does **not** call
  `firewall.exposeService`; caddy is a prerequisite `public_web` provider, so the
  ingress is present.
- Consumers that manage their *own* public hostname today
  (authentik/forgejo/npm-cache-node all call `dns_registrar.registerHost` from
  their hooks) are unaffected. D1 fixes the gap for hostless static-site /
  reverse-proxy modules that go through `public_web` and currently miss it.

### D2 — the route path's DNS wiring is authoritative and LOUD, not best-effort

Correct-by-construction + loud failure is the governing principle (we do **not**
add "verify after write" — a success must *mean* success). Today `register_route`
registers internal DNS **best-effort**: it swallows failures as non-fatal
warnings (`public-web.ts:779-784`) and **silently skips** when `internalDnsIp` is
falsy — the exact "reports success but didn't happen" trap. Under this design,
wiring a route's reachability (internal record **and** the new public record from
D1) is **required**: if it cannot be done (no `dns_registrar`, no resolvable
external IP, a write error), the deploy **fails loudly with an actionable error**,
not a swallowed warning. This authoritative wiring lives in `register_route`'s
**synchronous** path (where a failure can fail the originating deploy) — not in
the async `routes_changed` handler, which cannot surface a failure to the deploy.

## 4. Locked mechanism choices

### M1 — `register_route` obtains the firewall external IP from `public_web` data

`register_route` needs the public `externalIp` for the D1 record but today only
has `firewallNatIp` injected. **Caddy publishes its `externalIp` in the
`public_web` capability data** (it already learns it from its own
`firewall.exposeService` at install), and `register_route` reads it the same way
it reads `firewallNatIp`. No new capability dependency on the route path.
*(Chosen over having `public_web` call `firewall` directly, or a system-level
public-IP value — both are larger changes for no benefit here.)*

### M2 — set the public record before the ACME wait; don't false-fail during convergence

- **Order:** the public A record (D1) is set/overwritten **before** Caddy waits on
  ACME, so validation sees the correct IP, not a stale one. (Caddy's on_install
  already registers before its ACME wait; the route path must preserve that.)
- **Convergence:** caddy's `on_install` currently waits 90s for the cert then
  **hard-fails**. A first deploy on a new hostname must not be reported `failed`
  solely because the cert is a few seconds behind or a stale record's TTL hasn't
  expired. Surface "cert pending / converging" distinctly from "unhealthy" (the
  `health_check` hook already treats DNS as `warn`→`degraded`; the gap is the
  on_install hard-fail). A low DDNS TTL shrinks the stale-record race. This is a
  robustness refinement, largely handled once D1 sets the record at the right
  moment; it does **not** relax D2's loud-failure contract (a genuine wiring
  failure is still loud — this only distinguishes normal convergence from failure).

## 5. Recurrence gate

An e2e / capability test that publishes a static site on a **new public hostname**
(not a caddy base hostname) and asserts: a public `dns_registrar` registration →
the firewall external IP, and reachable HTTPS with a valid cert — from a single
deploy. And a negative test: when the public path cannot be wired, the deploy
**fails loudly** (D2), not silently degraded. Fails against today's code.

## 6. Implementation sketch (for beading)

1. **(D1)** `register_route` registers the public A record via
   `dns_registrar.registerHost({ fqdn, ip: externalIp })`, idempotent; caddy
   publishes `externalIp` in `public_web` data (M1).
2. **(D2)** make the route path's internal + public DNS wiring authoritative and
   loud — remove the swallow/skip; fail the deploy with an actionable error when
   reachability can't be wired.
3. **(M2)** ensure the public record is set before the ACME wait on the route
   path; soften caddy's on_install hard-fail into a "converging" state; low DDNS
   TTL.
4. **Recurrence gate** (§5).
5. **Docs:** `MODULE_DEVELOPMENT_GUIDE.md` / `public_web` capability docs — state
   that `public_web` owns public reachability for its routes, and that route DNS
   wiring is authoritative (fails loudly).

## 7. Related

- **#329** — the internal-resolution twin, **split out** (root cause unconfirmed;
  blocked on a live reproduction — see the issue's re-investigation comment).
- **#331** — celilo-mgr resolves via public `1.1.1.1` instead of the internal
  resolver; a separate bug that tainted #329's evidence.
- **ISS-0035** — `web_routes` as source of truth for serving; D1 extends it to the public path.
- **ISS-0094 / ISS-0156** — internal split-horizon values / source-based views.
