# Internal DNS — split-horizon for every published hostname (ISS-0029)

## Status

**Design for review.** 2026-06-04. Implements ISS-0029. Plan validated against
the codebase; three decisions flagged for the operator (§Decisions).

## Problem

The internal resolver (`dns_internal`, provided by technitium/knot) only serves
records under its *configured* zones (`config.domain` + registrar
`managed_domains`). A module that publishes a hostname under any other domain —
e.g. `apt.celilo.computer` when the configured zone is `example.net` — gets
its `registerRecord` rejected ("No internal zone matches host"), so internal
clients can't reach it by its internal IP. `celilo.computer` is wholly
celilo-owned, so there is no "unknown host" NXDOMAIN risk in making the resolver
authoritative for it — the resolver simply needs to learn the domain.

Two correctness gaps:

- **Forward / auto-create:** a live `registerRecord` for a host outside the
  served zones must *create* the Primary zone on demand, not reject.
- **Backfill / reconcile:** when the resolver is (re)deployed, it must
  re-establish the FULL desired record set from celilo's durable state —
  a module that published before the resolver existed (or before a redeploy)
  won't spontaneously re-register.

## Design

**One code path for both gaps: the capability's `registerRecord`.** Reject the
generate-time-host_vars alternative — it would duplicate zone/record logic in
the Ansible role and split the source of truth (exactly what caused this bug).

- **Auto-create (forward):** in each provider's `resolveZone`, when no
  configured zone suffix-matches the host, compute `registrableDomain(host)`,
  `ensureZone(zone)` (idempotent, tolerate "already exists"), add it to the
  in-memory zone set, and proceed. Technitium: one HTTP `zones/create?type=Primary`
  call. Knot: control-plane op (see Decision 2).
- **Backfill (reconcile):** extend the EXISTING `dns-provider-backfill.ts`
  (already wired into `module-deploy.ts:1289`, already replays per-`module_systems`
  records through the provider on every deploy). Add a sibling
  `backfillWebRouteDns` that enumerates distinct `web_routes.hostname`, resolves
  the record value (Decision 3), and calls the provider's `registerRecord` once
  per hostname. Same capability path as live → backfill and live can't diverge.
- **Zone derivation:** `registrableDomain(host)` — exported from
  `@celilo/capabilities` so both provider modules import it (no cross-module
  import). eTLD+1 (Decision 1).
- **Do NOT route web-route FQDNs through `on_system_event`** — it concatenates
  `<hostname>.<zone>` per zone, which corrupts an already-FQDN host
  (`apt.celilo.computer` → `apt.celilo.computer.example.net`). Keep them on the
  direct-`registerRecord` path. (The concatenation is a latent bug for FQDN
  hostnames — flag as a defensive follow-up, not required here.)

## Phased build

0. `registrableDomain(host)` helper + unit tests in `@celilo/capabilities`.
1. **Technitium auto-create** — `ensureZone` + `resolveZone` no-match branch
   creates the zone via `zones/create`; unit tests via injectable `fetchImpl`.
2. **web_routes backfill** — factor `resolveFirewallNatIp(db, masterKey)` out of
   `capability-loader.ts`; add `backfillWebRouteDns`; call from
   `module-deploy.ts` next to `backfillProviderDns`; tests.
3. **Knot parity** — `ensureZone` via `knotc conf-* + zone-reload`, OR
   generate-time `knot_zones` injection (Decision 2). After technitium ships.
4. **e2e** — publish a route under a non-configured domain, redeploy the
   provider, internal-resolve it from an internal-zone container, assert the
   record value. Exercises auto-create + backfill.

## Decisions for the operator

1. **Zone derivation:** 2-label eTLD+1 heuristic (no dep; correct for
   `.computer`/`.net`/`.com`/`.org` — the whole homelab surface; wrong only for
   multi-label suffixes like `.co.uk`) vs. add `tldts` to `@celilo/capabilities`.
   **Recommend: heuristic.**
2. **Knot control path:** does the knot `dns_internal` capability run on the knot
   host (local `knotc` socket) or remotely (needs ssh / generate-time zone
   injection)? **Recommend: resolve after technitium ships (Phase 3).**
3. **Record value — RESOLVED (ISS-0094 / ISS-0095 / ISS-0098).** Two live paths
   once disagreed:
   - `public-web.ts` registered a published route's hostname at the **firewall
     NAT IP** ("so internal users reach the service via the iptables DNAT rules").
   - caddy `setup-network.ts` registered caddy's own hostnames at **caddy's own
     container/DMZ IP** (commit 97dbc97), arguing the NAT IP "would be wrong for
     multi-network homelabs".

   The DMZ-IP path was the bug. The shared internal resolver's real consumer is the
   operator's **unmanaged LAN devices**, which reach caddy ONLY through the firewall
   NAT ingress — they have no route into the 10-net zones to hit caddy's DMZ host IP.
   So **caddy now registers the firewall natIp** (ISS-0094), matching `public-web.ts`.
   The "natIp is wrong for cross-zone" reasoning was inverted: caddy's DMZ IP only
   works on a flat single-network homelab. Corollaries shipped with it:
   - **10-net zone clients do NOT use the shared resolver for caddy-fronted
     hostnames.** A zone consumer that reaches e.g. `auth.<domain>` server-side
     (forgejo OIDC auto-discover, lunacycle JWKS) gets a celilo-injected
     **/etc/hosts** pin to caddy's DMZ ingress (ISS-0095) — never natIp, which the
     app zone can't route to. The shared resolver answers natIp only for the LAN
     devices celilo can't configure. dmz_ip is relayed to consumers via the `idp`
     capability data (caddy public_web → authentik idp.data.dmz_ip → consumer).
   - **The firewall must actually CREATE the natIp ingress** (assign natIp on its
     internal interface + DNAT it to the service). `firewall.exposeService` now does
     this on the direct-external path too, not just the upstream-delegation path
     (ISS-0098); previously natIp was REPORTED but never created — prod worked only
     because briq had it hard-coded.
   - Resolved follow-up (ISS-0101): the dns_internal per-system bridge used to
     register system identity as `<hostname>.<domain>`, colliding with public_web
     FQDNs — a caddy host named `www` overwrote `www.<domain>` with caddy's DMZ
     IP. System identity now lives under `<hostname>.infra.<domain>` (both
     providers), disjoint from the public service namespace. The earlier
     "Technitium zone-creation race" framing was a red herring (the e2e repro
     disproved it). See apps/celilo/designs/SYSTEM_DNS_INFRA_NAMESPACE.md.

## Related

- ISS-0029 (this), ISS-0022 (technitium aspect e2e), [[v2/LXC_INTERNAL_DNS.md]].
