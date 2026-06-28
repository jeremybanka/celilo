# Internal DNS — source-based zone views for caddy-fronted hostnames

## Status

**Design for review. 2026-06-24; architecture corrected 2026-06-26.** Revisits
the deliberate ISS-0095 decision in [[v2/INTERNAL_DNS_SPLIT_HORIZON_RECONCILE.md]]
§Decision 3 ("10-net zone clients do NOT use the shared resolver for caddy-fronted
hostnames"). **This supersedes ISS-0095 and reverses that ISS-0094 stance** — the
protected zones now DO resolve fronted names via the shared resolver.

**Terminology (strict — see CLAUDE.md glossary).** `internal` is the SPECIFIC
celilo zone: the (typically un-managed) operator LAN whose devices default-route
to a *separate* egress firewall (e.g. greenwave), so they cannot route into the
10-net. **"Protected zones"** = the celilo-managed set `{dmz, app, secure}` behind
`fw-main`. `fw-main` routes **between protected zones with no NAT** (source
preserved, no hairpin), but **NATs protected↔`internal`** (because `internal`'s
gateway is a different firewall — preserving the source would break return
routing). This NAT asymmetry is the load-bearing fact for resolver placement (§).

**Validated end-to-end 2026-06-26** in cele2e: the full chain (caddy deploy →
`registerRecord` → `reconcileViews` → per-zone Unbound answer) works; the only
gap was resolver *placement*, diagnosed live — see §Architecture.

## Problem

caddy lives in `dmz`. A caddy-fronted hostname (`git.celilo.computer`,
`auth.<domain>`, …) must resolve to **different IPs depending on the querying
client's zone**:

- **`internal`-zone devices** (the operator's un-managed phones/laptops) have no
  route into the 10-net, so they reach caddy *only* through the firewall's natIp
  DNAT → they need the **natIp**. (Registering caddy's own dmz IP here caused the
  ISS-0094 `internal` outage.)
- **Protected-zone systems** (`dmz`/`app`/`secure` — e.g. forgejo in `app`
  calling `auth.<domain>`, the forgejo-builder runner in `dmz` calling
  `git.celilo.computer`) route to caddy's **dmz IP directly** (protected↔protected
  has no NAT), so they need **caddy's dmz IP**.

The internal resolver (`dns_internal`, provided by **technitium** OR
**knot-unbound-internal**) answers **one IP for everyone** today. There is no
source-based "view": Unbound is a blanket `access-control: 0.0.0.0/0 allow`
(`modules/knot-unbound-internal/ansible/roles/dns_internal/templates/unbound.conf.j2:7`),
Knot's only ACL is the TSIG update key
(`.../templates/knot.conf.j2:21-24`), and Technitium serves a single Primary
zone per domain. The record model is `{host, type, value, zone?}`
(`packages/capabilities/src/dns-internal.ts:11-28`) where `zone?` selects the
*authoritative domain*, **not** a source-network audience.

So caddy registers the **natIp** for everyone
(`modules/caddy/scripts/setup-network.ts:206-267`), and the gap for in-zone
clients was filled by having **each consumer module inject an `/etc/hosts` pin**
to caddy's zone IP (ISS-0095): forgejo's `lineinfile`
(`modules/forgejo/ansible/roles/forgejo/tasks/main.yml.tpl:18-31`),
forgejo-runner's and forgejo-builder's SSH appends (`scripts/setup.ts` step 0),
and the proposed `host_pins:` framework generalization
([[apps/celilo/designs/CADDY_HOST_PINS.md]]).

**Two defects with that approach:**

1. **Ownership is in the wrong layer.** DNS resolution for this network is the
   job of the `dns_internal` capability (technitium / knot-unbound-internal),
   not of every app that happens to call a fronted hostname. The pin pattern
   makes forgejo/-runner/-builder responsible for DNS correctness, and the
   `host_pins:` proposal would entrench that across every future consumer.
2. **It doesn't survive a cloud-init VM (ISS-0156).** The pin lands in
   `/etc/hosts`, which a Proxmox cloud-init VM (`manage_etc_hosts: true`,
   injected by Proxmox's native generator) regenerates on **every boot** —
   wiping the pin and crash-looping the forgejo-builder runner after any
   reboot/resize. The LXC consumers only "work" because their `/etc/hosts` is a
   persistent bind-mount. The pin is fragile by construction.

The resolver **already** has everything needed to fix this at the right layer:
the `dns-client-config` base-module-aspect (shipped by both providers) already
points **every** system's `/etc/resolv.conf` at the resolver and is handed the
target system's **zone** (`target_zone`, "available but not consumed here" —
`modules/*/base-module-aspect/.../dns-client-config/tasks/main.yml`). The
zone→subnet map exists in `systemConfig` (`network.<zone>.subnet`, read by
`apps/celilo/src/services/zone-detector.ts:51-65`). Nothing plumbs it to the
resolver yet.

**Today: aspect vs. pin (two distinct mechanisms — don't conflate).** Each zone
system carries two unrelated things. (1) The **`dns-client-config` aspect**
writes only `/etc/resolv.conf` (`nameserver <resolver-ip>`) — fleet-wide, owned
by the DNS provider; it **never touches `/etc/hosts`**. (2) The **`/etc/hosts`
pins** are written by the **consumer** modules (forgejo's `lineinfile`,
forgejo-runner's/-builder's SSH append) — per-consumer, owned by the app. This
design moves fronted-name resolution into the resolver so that **neither** the
aspect nor the consumers carry it: the aspect keeps doing only its resolv.conf
job, and the consumer pins are deleted.

## Architecture — the resolver must live in a protected zone

Source-based views require the resolver to **see each client's real source IP**.
`fw-main` NATs protected↔`internal` traffic (necessary: `internal` hosts
default-route to a different egress firewall, so a preserved source would break
return routing). So a resolver placed in `internal` sees **every** protected-zone
query as `fw-main`'s address — it structurally cannot tell `dmz` from `app` from
`secure`, and source-based views are impossible there. That is the topology, not
a bug to patch (confirmed live in cele2e 2026-06-26: a `dmz` client querying an
`internal`-zone resolver arrived SNAT'd to the natIp; a one-line `RETURN`
exclusion restored the correct per-zone answer, proving the mechanism and
isolating placement as the sole gap).

**The fix is placement.** Move the `dns_internal` provider
(`knot-unbound-internal` / `technitium`) into a **protected zone** — `dmz`,
alongside caddy. Because protected↔protected is **not** NAT'd, a `dmz`-resident
resolver sees the **real source IP of every protected-zone client** (`dmz`,
`app`, `secure`) and can answer each its view. Only `internal` queries are NAT'd —
which is exactly right, because `internal` is the one zone that must get the natIp.
This collapses the split-horizon to a single, self-enforcing distinction: *"did
this query arrive without crossing `fw-main`'s NAT (a protected zone) → caddy's
dmz IP; or via the natIp DNAT (`internal`) → the natIp."*

**Reaching the resolver from `internal`.** Once the resolver is in `dmz`,
`internal` devices (which can't route into the 10-net) reach it through a
firewall DNAT. The firewall allocates a **dedicated ingress IP on the `internal`
network for DNS** (a distinct address from caddy's natIp — keeping the resolver's
reachability independent of caddy's lifecycle), DNAT'd to the resolver's `dmz`
IP:53. The DNAT preserves the client source (ISS-0098), so an `internal` query
arrives as its `192.168.x` address → matches no protected view → natIp default.
**This DNS-ingress IP is only the transport** for reaching the resolver; it is
NOT the answer. The resolver still returns caddy's natIp for fronted names to
`internal` clients (so they then connect to caddy). The router's DHCP DNS for the
un-managed `internal` devices points at this DNS-ingress IP (an operator/greenwave
change — a prerequisite, noted in §Build).

**`dns-client-config` aspect — per-zone target.** The aspect (already handed
`target_zone`) writes `/etc/resolv.conf`:
- **protected-zone** systems → the resolver's `dmz` IP (queried directly).
- **`internal`-zone** systems → the DNS-ingress IP (via the firewall DNAT).

## Design

**Teach the `dns_internal` providers source-based split-horizon "views": for a
caddy-fronted hostname, answer caddy's dmz IP to protected-zone clients and the
natIp to `internal` clients — keyed on the querying client's source subnet, with
the resolver placed in `dmz` so it can see those sources.** Then delete every
`/etc/hosts` pin; no host file is co-owned with cloud-init anywhere.

This is the resolver doing its job. The pin pattern (ISS-0095) and the
`host_pins:` framework proposal (CADDY_HOST_PINS.md) are **superseded** by it.

### 1. knot-unbound-internal — Unbound `view:` overrides

> **As-built note (2026-06-26).** The mechanism below is the SHIPPED design,
> refined from the original draft during construction. Two changes: the client→
> view mapping uses `access-control-view` (a `server:` directive), not a
> `match-clients` line inside the view; and the per-hostname overrides are
> written into a **persistent config include** (rewritten wholesale + `systemctl
> reload unbound`), **not** runtime `unbound-control view_local_data`. The latter
> is ephemeral — lost on any restart/reboot — which would re-introduce the exact
> ISS-0156 fragility this work removes. Persistent config survives reboots; the
> reconcile is the single writer. Behaviour verified against real Unbound 1.19
> (dmz source → caddy IP, LAN source → natIp, `view-first` fall-through intact).

Unbound is the client-facing resolver; Knot is authoritative behind it. The
default (authoritative) answer stays the natIp in Knot — exactly what caddy
registers today, exactly what LAN devices need. The **per-zone override** lives
in Unbound `view:` clauses, with clients mapped to a view by their zone subnet
(`access-control-view`); `view-first: yes` consults the override before the
global stub, falling through to Knot for everything not overridden:

```
# /etc/unbound/unbound.conf.d/celilo-views.conf — rendered wholesale from the
# ledger by reconcile_views; one view: clause per zone (Unbound rejects two
# clauses with the same name, so the full set must be one clause).
server:
  access-control-view: 10.0.10.0/24 dmz-view   # ← network.dmz.subnet (operator config)
view:
  name: "dmz-view"
  view-first: yes
  local-data: "git.celilo.computer. 300 IN A 10.0.10.10"
```

- **One include, rewritten wholesale.** `reconcile_views` renders the COMPLETE
  per-zone override set from the ledger and writes the include over SSH (the
  firewall-capability pattern — the function runs on the orchestrator, Unbound's
  control surface is host-local), fail-safe: `unbound-checkconf`-gated with a
  backup-on-failure, then `systemctl reload unbound`. Durable across reboot AND
  redeploy (it's persistent config). The natIp default still goes to Knot via
  `nsupdate` (`dns-internal-functions.ts`); the role seeds a header-only baseline
  so unbound starts before the first reconcile.
- **Single writer, ledger-driven.** The registration wrapper
  (`withDnsInternalLedger`) calls `reconcile_views` from the full ledger set
  after any fronted register/delete — so the live `public_web`/caddy path and the
  deploy-time backfill converge on the same config. No-op for providers without
  view support (technitium today — Decision 6).
- LAN/`internal` clients match **no view** → fall through to Knot → natIp.
  Unchanged behavior for the audience ISS-0094 protected.

**Runtime model — registering a site is a live call, not a redeploy.**
`registerRecord` is a capability *function* (`defineCapabilityFunction`) that the
caller invokes live during its own deploy: caddy calls it from its `on_install`
hook (`setup-network.ts`), and the knot provider's handler runs `nsupdate`
(RFC 2136 over TSIG) against the *already-running* Knot for the natIp default;
technitium's runs an HTTP API call. The resolver module is **not** redeployed
when a name is registered. The view override keeps that live shape:
`reconcile_views` SSHes the rewritten include to the running resolver and
`systemctl reload`s it (parallel to the live `nsupdate`) — no redeploy. It is
durable *because the SSH'd file is persistent config*, not because the call is a
deploy. The reconcile is also re-run by the deploy-time backfill, so a resolver
redeploy reconstructs the full set from the ledger.

### 2. technitium — Split Horizon app

Technitium's equivalent is its **Split Horizon** DNS App (per-network record
overrides). The provider's `registerRecord`
(`modules/technitium/scripts/dns-internal-functions.ts:200-227`) sets the
authoritative natIp record as today and, for a fronted hostname, configures the
Split Horizon app's network→override map via the API. (Exact app config schema
to validate — Decision 3.)

### 3. Capability contract — carry the zone-routable value on the record

`registerRecord` needs to know caddy's zone-routable IP in addition to the
natIp. caddy already has it: its own dmz-zone address (`systemIp` in
`setup-network.ts`), the same value it relays to consumers today as
`idp.data.dmz_ip` / `source_forge.forge_dmz_ip`. Minimal contract delta
(`packages/capabilities/src/dns-internal.ts`):

```ts
export interface DnsRecordRequest {
  host: string;
  type: string;
  value: string;            // LAN/default answer — the firewall natIp (unchanged)
  zone?: string;            // authoritative domain (unchanged)
  zoneRoutableValue?: string; // NEW: in-zone answer — caddy's zone IP.
                              // When set, the provider materializes per-zone
                              // view overrides to this value (all zones except
                              // internal/LAN) in addition to the natIp default.
}
```

caddy passes `zoneRoutableValue: systemIp` alongside `value: natIp`. The
provider owns the zone→subnet→view materialization. Riding the field on the
record (vs. a separate function) means the **existing** desired-state replay —
`backfillWebRouteDns` / `dns-provider-backfill.ts`, already invoked on every
provider deploy — re-establishes the view overrides for free after a resolver
redeploy, with no second backfill path. (Contract-shape alternatives in
Decision 1.)

The contract does **not** already express this. `zoneRoutableValue?` is new and
orthogonal to the existing `zone?`: `zone?` selects the **authoritative domain**
the record lands in (longest-suffix), whereas `zoneRoutableValue?` selects a
**second answer for a different audience** (in-zone clients) for the *same*
record. One axis is "which domain"; the other is "who's asking."

### 4. Plumb the zone→subnet map into the resolver

The resolver module needs `network.<zone>.subnet` at generate time to template
the `match-clients` blocks. Expose the per-zone subnets to the
technitium/knot-unbound modules as system variables (the values already live in
`systemConfig`; `zone-detector.ts` reads them). Roles do **not** hardcode any
subnet — they template from operator config (per CLAUDE.md's "never pin a literal
address to a zone role").

### 5. Delete the pins — last, after views are proven

Once the resolver answers correctly per zone and an e2e proves it (Testing),
**remove** the `/etc/hosts` pin from every consumer:
forgejo (`lineinfile`), forgejo-runner and forgejo-builder (`setup.ts` step 0),
the `forge_dmz_ip`/`idp_dmz_ip` plumbing that exists *only* to feed those pins,
and shelve the `host_pins:` framework (CADDY_HOST_PINS.md). **Sequencing
matters:** removing a pin before its zone's view answers correctly is an outage.
Views first, verify, then pins.

## Build status & remaining work

**Already built + unit-tested (and the view mechanism validated live in cele2e):**
- ✅ **Contract** — `zoneRoutableValue?` on `DnsRecordRequest`, `ViewOverride`,
  optional `reconcileViews(overrides)`.
- ✅ **Durable state** — `dns_internal_records.zone_routable_ip` + migration 0012
  + `listViewOverrides`.
- ✅ **knot-unbound views** — `unbound-views-builder` (one `view:` per protected
  subnet, all answering caddy's dmz IP; `view-first`; output validated against
  real `unbound-checkconf`) + fail-safe SSH reconcile (`celilo-views.conf` +
  `systemctl reload`) + `reconcile_views` + `source: system` subnet vars +
  `unbound.conf` include + role baseline.
- ✅ **Reconcile wiring** — ledger wrapper drives `reconcile_views` from the full
  set; all three registration paths (caddy own hostnames, `public_web` routes,
  backfill) carry `zoneRoutableValue`.

**Remaining (the 2026-06-26 architecture correction):**
1. **Move the resolver to `dmz`** — `knot-unbound-internal` + `technitium`
   manifests: `zone: internal` → `zone: dmz`. (This is *the* fix; the view
   machinery above already works once the resolver can see protected sources.)
2. **Dedicated DNS-ingress IP + DNAT** — the firewall allocates a distinct
   `internal`-network address DNAT'd to the resolver's `dmz` IP:53. Verify whether
   the `firewall` capability allocates a per-service ingress IP today or needs
   extending. The resolver module obtains it via the `firewall` capability.
3. **`dns-client-config` aspect** — branch on `target_zone`: protected → resolver
   dmz IP; `internal` → DNS-ingress IP.
4. **e2e (corrected)** — resolver in `dmz`; assert a fronted hostname resolves to
   caddy's dmz IP from `dmzSystem`/`appSystem` vantages and to the natIp from
   `internalDevice`. The recurrence gate.
5. **technitium parity** — Split Horizon app (Decision 6).
6. **Remove the pins** — forgejo / -runner / -builder; supersede ISS-0095 +
   CADDY_HOST_PINS.md. **Only after #1–4 prove the protected path end-to-end.**

**Operator prerequisite (out of celilo's code):** the router/greenwave DHCP DNS
for un-managed `internal` devices must point at the DNS-ingress IP.

## Testing strategy

- **Unit:** provider `registerRecord` with `zoneRoutableValue` issues the right
  `view_local_data` per non-LAN zone + the natIp authoritative write; no view
  override when absent; backfill replays both. Contract helper tests.
- **e2e (the real signal):** the cele2e topology has the `internal`, `dmz`,
  `app`, `secure` zones + `fw-main` + per-zone vantages (`dmzSystem`, `appSystem`,
  `internalDevice`). With the resolver in `dmz`: from a **protected-zone** vantage
  (`dmzSystem`/`appSystem`) resolving a fronted hostname → **caddy's dmz IP**; from
  the **`internal`** vantage → **natIp**. Assert the actual answers, not "it ran."
  Also the recurrence gate ISS-0156 asked for: a reboot of a protected-zone system
  leaves it resolving correctly because the *resolver* is right — no per-host pin
  to wipe.
- **No cheats** (CLAUDE.md): public DNS never serves an internal IP; the view
  override is internal-resolver-only; ACME/public path is untouched (caddy still
  gets natIp publicly).

## Decisions for the operator

1. **Contract shape.** (a) `zoneRoutableValue?` field on `DnsRecordRequest`
   [**recommend** — smallest delta, rides existing backfill]; (b) explicit
   `views?: Array<{audience, value}>` for full per-audience control; (c) a
   dedicated `registerFrontedHostname({host, natIp, zoneIp})` function that
   isolates split-horizon but needs its own backfill path. Recommend (a).

<!--COMMENT
a is good.
-->
  
2. **Which zones get the override, and to what IP.** caddy lives in `dmz`; its
   zone-routable IP is its `dmz` address. `dmz`→`dmz` is same-subnet (trivially
   routable). The existing forgejo (`app`) pin to `idp_dmz_ip` works, implying
   `app`→`dmz` is firewall-routed — so `app`/`secure` views would also answer
   caddy's `dmz` IP. **Confirm inter-zone routing (`app`/`secure` → `dmz`) is
   guaranteed by the firewall**, or scope views to `dmz` only initially.

<!--COMMENT
yes; these are all correct. address translation is only done to/from the internal network.
-->
  
3. **Resolver mechanism validation.** Confirm the installed Unbound supports
   runtime `unbound-control view_local_data` (1.6+); confirm the Technitium
   Split Horizon app's API config shape. If a runtime control path is missing,
   fall back to config-templating + reload.

<!--COMMENT
can't you confirm this? not sure what you're asking here.
-->
  
4. **`external` zone (VPS/cloud).** External systems reach services via public
   DNS, not the internal resolver — likely no view. Confirm out of scope.

<!--COMMENT
correct. out of scope
-->
  
5. **Record ownership / precedence (ISS-0105).** A view override is a new
   intent on top of the natIp default. Define how it arbitrates with the
   ownership/precedence model the reconcile doc envisions (likely: the override
   is a property of the same public_web-owned record, not a competing writer).

<!--COMMENT
yes, exactly
-->
  
6. **Provider order & parity.** knot-unbound-internal is the lighter default —
   build views there first, technitium Split Horizon parity after (matches the
   ISS-0029 "after technitium ships" pattern, inverted here). Confirm both must
   stay at capability parity before the pins are removed (a fleet on technitium
   must not regress).

<!--COMMENT
yes. good plan.
-->

## Critical files

**New:** this doc.

**Contract:** `packages/capabilities/src/dns-internal.ts` (record field),
`apps/celilo/src/services/dns-provider-backfill.ts` (carry the field).

**Providers:** `modules/knot-unbound-internal/ansible/roles/dns_internal/templates/unbound.conf.j2`
(view blocks), `modules/knot-unbound-internal/scripts/dns-internal-functions.ts`
(view_local_data), and the technitium equivalents
(`modules/technitium/...`).

**Producer:** `modules/caddy/scripts/setup-network.ts` (pass `zoneRoutableValue`),
`packages/capabilities/src/public-web.ts` (its internal-DNS registration path).

**Zone map:** `apps/celilo/src/services/zone-detector.ts` (source of
`network.<zone>.subnet`); resolver module manifests (expose subnets).

**Removed (Phase 7):** the `/etc/hosts` pin in
`modules/forgejo/ansible/roles/forgejo/tasks/main.yml.tpl`,
`modules/forgejo-runner/scripts/setup.ts`,
`modules/forgejo-builder/scripts/setup.ts`, and the `forge_dmz_ip` / `idp_dmz_ip`
plumbing that exists only to feed them.

## Related

- Supersedes the pin decision in [[v2/INTERNAL_DNS_SPLIT_HORIZON_RECONCILE.md]]
  §Decision 3, and the `host_pins:` framework in
  [[apps/celilo/designs/CADDY_HOST_PINS.md]] (ISS-0095).
- [[v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md]] (multi-domain split-horizon —
  the *domain* axis; this doc adds the orthogonal *source-zone* axis).
- ISS-0094 (natIp for LAN), ISS-0095 (the pin being replaced), ISS-0156
  (reboot wipes the pin — the trigger), ISS-0105 (record ownership/precedence),
  ISS-0029 (auto-create zones).
- `apps/celilo/designs/SYSTEM_DNS_INFRA_NAMESPACE.md` (the `infra` namespace,
  disjoint from fronted hostnames — unaffected).
