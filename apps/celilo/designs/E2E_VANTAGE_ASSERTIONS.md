# E2E vantage-point network assertions

## Status

**Design for review. 2026-06-14.** Subsumes ISS-0106 (least-privileged-vantage gap)
into a full framework. Co-designed with psbanka (overseer session). Tracked by
ISS-0117.

## Context

Three bugs this session — ISS-0101 (`www` → DMZ container IP), ISS-0111 (git-ssh →
container IP), and the ISS-0095 risk — all **passed e2e and broke in prod for the same
reason**: the test asserted network state from a box (the `management` container) with
routes into *every* zone, so it could reach things a real consumer can't. A green from
the wrong vantage is worse than no test.

This is the **e2e twin of `celilo doctor` (ISS-0113)**: the doctor asserts real prod
signal; this asserts real network signal *from the box a real consumer occupies*. Same
meta-principle — assert the real thing from the right seat — across prod and e2e.

The harness already has the hard pieces: `dockerExec` (run anything from any container)
and `ZONE_SUBNETS` (it knows each zone's subnet, so it can classify a resolved IP by
zone). Missing is the typed assertion layer on top.

## Design decisions

### D1. `from` is required — no default vantage

Every assertion takes an explicit `from: <vantage>`. There is **no default**. Rationale
(per psbanka): an implicit default that later changes silently alters every test's
meaning; explicit-everywhere means introducing a new vantage can't break an existing
test. The retrofit names every test's vantage.

"Least-privileged vantage" is **guidance, not a default**, and it's about *routability,
not security*: the `management` box has routes into all zones, so a probe from it reaches
a `dmz` container directly — which a real user never can (the ISS-0101/0111 false-green).
So: pick the vantage a real consumer occupies (usually `internalDevice`); use
`management` explicitly and rarely.

### D2. Transport: a typed probe-agent at each vantage, not raw shell

A small **probe-agent** runs at each vantage and exposes the verbs (§D3) over a typed
RPC; the harness calls it and gets typed results back. This beats `dockerExec`-ing
arbitrary shell — it sidesteps the host-shell-wrapping footguns CLAUDE.md documents
(`$(...)` eval, `\n` mangling, quote termination) and returns structured data, not
scraped stdout. Same instinct as the celilo MCP (ISS-0112): a typed surface over the
operations.

- Raw `dockerExec` + shell stays as a **developer escape hatch** for ad-hoc probing.
- Build-vs-reuse (decide): a dedicated tiny agent vs a `celilo probe` subcommand shipped
  to vantages. Leaning dedicated + minimal (no celilo install needed on a bare
  `internalDevice`), sharing the zone-classification helper with the doctor.

### D3. The probe toolbox + the options-object API

Every verb takes a single options object (so the API extends without breaking call
sites); `vantage`/`from` + the subject are required.

- **`resolveFrom({ from, name, method?, server? })`** → the IPs that vantage gets.
  `method`: `undefined`/`"system"` (the vantage's real stack — resolv.conf *and*
  /etc/hosts), `"dns"` (+ optional `{ server }` to query a specific resolver directly),
  `"hostfiles"` (the /etc/hosts layer only). The three methods are how we test the
  layers independently (system-resolved vs resolver-direct vs the host-pin layer — the
  whole point of ISS-0095).
- **`assertResolvesInZone({ name, from, zone, method? })`** → resolve, classify the IP
  against the topology, assert the expected zone (§D5). The killer verb: `www.<domain>`
  from `internalDevice` MUST be `internal`/`external` (natIp/public), never a managed
  `dmz`/`app`/`secure` container IP.
- **`assertResolves` / `assertNxdomain({ name, from, ... })`** — positive + negative
  (an internal-only name must NXDOMAIN from `publicInternet`).
- **`ping({ from, target })`** — ICMP liveness.
- **`assertReachable` / `assertUnreachable({ from, host, port })`** — TCP connect. The
  crucial pair: `internalDevice` reaches `natIp:443` but NOT a `dmz` container directly;
  `appSystem` reaches an `app` peer but NOT a `secure` host (isolation, §D6). Covers
  non-HTTP (SSH:2222 — ISS-0111).
- **`assertHttps({ url, from, expectStatus?, expectCN?, expectCA? })`** — connect +
  **validate the real cert chain** (right CN, expected issuer/CA — Let's Encrypt /
  Pebble in e2e, never self-signed; no `--insecure`), + status/body. Cert provenance
  catches the skip-cert / `0.0.0.0`-sentinel cheats.
- **`http({ from, url, ... })`** — general HTTP interaction (headers/body), TLS-validated.
- **`tcpProbe({ from, host, port })`** — raw port open/closed (maybe; overlaps Reachable).
- **Playwright** — browser-side flows stay on the existing SOCKS-proxy vantage;
  `ignoreHTTPSErrors` remains the ONLY allowed TLS relaxation (Pebble CA isn't in the
  browser trust store) per CLAUDE.md.
- **Diagnostic** — `inspectResolution({ from, name })` returns the vantage's
  /etc/resolv.conf + matching /etc/hosts lines (debug a failed assertion; assert a
  host-pin is in effect — ISS-0095).

### D4. Vantage taxonomy — named by where the box sits

A vantage is the box you probe *from*. Named by its network location:

- **`internalDevice`** — an *unmanaged* device on the `internal`/Home LAN, **no route
  into `dmz`/`app`/`secure`**. The real end-user; the default *choice* for consumer
  tests (not a code default).
- **`dmzSystem` / `appSystem` / `secureSystem`** — a box living *inside* that managed
  zone (intra-zone + isolation tests).
- **`publicInternet`** — a box *outside* the firewall (what the real internet sees).
- **`management`** — the celilo-mgmt box (all-VLAN routes; the trap — explicit, rare).

(`internalResolver` is a *target*, not a vantage — query it via `resolveFrom({ method:
'dns', server })`.) Topology prerequisite: a real `internalDevice` container with no
managed-zone route must exist (ISS-0106 already flagged this).

### D5. Zone classification + the "no leak" rule

Classify a resolved IP by matching it against the topology's `ZONE_SUBNETS` (managed
zones) + the firewall's designated public IP. The "must never appear in a public DNS
answer" rule is two-pronged:

1. **Not in any celilo-managed zone subnet** (exact, via `ZONE_SUBNETS`).
2. **Not a reserved/special-use range** — loopback (127/8), link-local (169.254/16),
   `0.0.0.0/8` (and explicitly the `0.0.0.0` sentinel cheat), multicast (224/4),
   reserved (240/4); IPv6 ULA `fc00::/7`, link-local `fe80::/10`.

Note the e2e wrinkle: the sim's "public" IP is a **CGNAT stand-in (`100.100.0.100`,
RFC 6598)**, so a blanket private/CGNAT ban is wrong *in the sim* — which is why we use
`ZONE_SUBNETS` (managed) + the reserved-range check rather than "is it RFC 1918". In a
real deployment the full RFC 6890 special-use set (incl. RFC 1918 + RFC 6598) applies.

### D6. Isolation is a first-class assertion

The zone vantages let us assert what *shouldn't* work: `assertUnreachable` from
`appSystem` to a `secure` host proves zone isolation, not just the happy path. Zones are
isolated for a reason (CLAUDE.md inviolable rules); the e2e should prove it.

## The retrofit sweep — rubric

After the framework + `internalDevice` land, sweep all 18 module e2e tests and add the
assertions each needs, driven by what the module is:

- **fronts a public hostname** (caddy, forgejo, website, apt-repo, registry):
  `assertResolvesInZone` natIp from `internalDevice` (not a container IP); `assertHttps`
  from `internalDevice` with valid cert; no managed-IP leak to `publicInternet`'s resolver.
- **non-HTTP service** (forgejo SSH): `assertReachable` from `internalDevice` to natIp:2222.
- **DNS provider** (technitium, knot): split-horizon consistency (same name, different
  correct IP per vantage); resolver-direct (`method:'dns'`) vs system-resolved.
- **zone consumer of a fronted name** (forgejo OIDC — ISS-0095): resolves its issuer via
  the host-pin (`method:'hostfiles'`) while the shared resolver returns natIp — proving
  the layers are decoupled.
- **firewall / zones** (iptables, greenwave): isolation (`assertUnreachable` across zones).

## Implementation plan

1. **Zone classifier + reserved-range check** (shared with the doctor's DNS check).
2. **The probe-agent** + the typed verbs (§D3); `dockerExec` escape hatch retained.
3. **`internalDevice` vantage container** in the topology (no managed-zone route).
4. **Pilot retrofit** on the bugs that motivated this: caddy `www`→natIp, forgejo git-ssh
   (ISS-0111), forgejo OIDC host-pin (ISS-0095) — prove the framework catches them.
5. **Full retrofit sweep** of the remaining module e2e tests against the rubric.

## Related

- Subsumes **ISS-0106** (its "least-privileged vantage + assert-zone" is phases 1–4 here).
- Issues: ISS-0094/0095/0101/0111 (the bugs this would have caught), ISS-0113 (doctor —
  the prod twin; shares the zone classifier), ISS-0112 (MCP — same typed-surface
  instinct as the probe-agent).
- CLAUDE.md "E2E Tests Simulate REAL Internet — Inviolable Rules" (this enforces them).
