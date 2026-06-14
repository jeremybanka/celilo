# Internal DNS and Split-Horizon Domains

## Status

**Decisions resolved 2026-05-31; D1–D5 shipped 2026-06-02.** Computed
variables (D1), multi-zone split-horizon (D2/D3), zone derivation (D4
matching), and event-driven auto-registration (D5) — including the
module-owned `on_system_event` hook, the generic event→hook subscription
mechanism ([[v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md]]), and the L6 e2e
dispatcher — are implemented and green in e2e. Still open: **step 6**
(forward-on-miss vs strict-shadowing for unmanaged names) and graduating the
computed-variable concept to its own doc. Original design intent below.

Architecture design for how
Celilo manages the *internal* face of DNS — split-horizon zones across
every domain the home lab manages — and how that internal face stays
coherent with the *external* face provided by the `dns_registrar`
capability.

Triggered by a concrete failure (see [Motivating bug](#motivating-bug))
and a broader realization: **the same set of domains a home lab publishes
to the public internet usually wants a private, split-horizon counterpart
inside the network — and Celilo has no first-class model for that duality
yet.** This doc proposes one.

The design questions in the first draft were resolved with the operator
(see [Resolved decisions](#resolved-decisions)). DHCP-driven host naming,
internal-only ("unowned") domains, reverse zones, and a "primary internal
zone" concept were all considered and **cut** — recorded under
[Considered and rejected](#considered-and-rejected) so we don't relitigate
them.

One decision (D1) introduces a **new framework concept — the *computed
variable***, which is broader than DNS. It is specified in full here
because this feature is its first consumer, but it should likely graduate
to its own design doc (`v2/COMPUTED_VARIABLES.md`); see
[D1](#d1-computed-variables-and-dns_registrardomain_list).

## Context

Celilo today has two DNS-related capabilities that don't know about each
other:

- **`dns_registrar`** (provided by `namecheap`, v4.0.0) — the *external*
  face. Publishes A records to the public internet via a registrar's DDNS
  API. It does *not* expose a `domains` array; the namecheap manifest is
  explicit that the managed-domain set is derived from
  `Object.keys(secret.ddns_passwords)` and is **encapsulated inside** the
  registrar (used only for `registerHost`'s longest-suffix match). The
  public interface is just `registerHost({fqdn, ip?})`.

- **`dns_internal`** — the *internal* face. An authoritative + recursive
  resolver inside the network for split-horizon resolution. **Two modules
  provide it:** `technitium` (v1.0.0) and `knot-unbound-internal`. So this
  design targets the **`dns_internal` capability contract**, not a single
  module — both providers must implement the multi-zone behavior below.
  Today the contract is scoped to a **single** zone: technitium takes a
  required `domain` variable, creates exactly one Primary zone, and
  `registerRecord({host, zone?, type, value})` defaults to that one zone.

The two capabilities serve overlapping domains but are configured
independently — the operator sets the registrar's domains *and* separately
sets the internal resolver's `domain`, and they can (and did) drift.

### Motivating bug

Deploying `celilo-website` (which publishes to `celilo.computer`) ran the
`public_web` publish path, which called `dns_internal.registerRecord` for
`celilo.computer`. Technitium rejected it:

```
Technitium API zones/records/add: The domain name 'celilo.computer'
does not belong to the zone: example.net
```

Root cause: the registrar manages **two** domains (`example.net`,
`celilo.computer`), but the internal resolver was authoritative for only
**one** (`example.net`). There was no internal zone for `celilo.computer`,
so the split-horizon record had nowhere to land. The failure is currently
swallowed as non-fatal, so the public site works but has no internal
split-horizon record.

This was a deliberate limitation, not an accident. The technitium role
says so:

```yaml
# Only the primary zone is created here. Additional zones ... are
# managed via the dns_internal capability or manual configuration.
# That's why we DON'T auto-create zones for every registered domain.
# @psbanka - 2026-04: revisit when multi-domain split-horizon is needed.
```

This doc is that revisit.

### Why this matters now

`celilo-mgr` (the new management box at 10.0.120.10, see
[[v2/CELILO_MGMT_MIGRATION.md]]) is slated to be the internal DNS server
for the operator's real network. So the internal-DNS model stops being a
test-rig concern and becomes load-bearing for the production home lab.
Getting the architecture right before that cutover is the point.

## The core architectural idea: external/internal domain duality

Today a "domain" enters Celilo only through whoever provides
`dns_registrar`. We give the managed-domain set two independent faces:

| Face | Capability | Authority | Resolves from |
|---|---|---|---|
| **External** | `dns_registrar` | public registrar (Namecheap) | the public internet |
| **Internal** | `dns_internal` | technitium / knot-unbound (split-horizon) | inside the network only |

Every managed domain gets **both** faces by default: public A records via
the registrar, and a split-horizon internal zone via the internal
resolver (internal clients get the LAN IP; the world gets the firewall's
external IP). There is one set of domains; the two providers each render
their face of it. Crucially, the internal resolver learns the domain set
**from the registrar**, via a *computed variable* (D1) — not a
hand-maintained second list — so the two faces cannot drift.

> **What "the LAN IP" means for caddy-fronted hostnames (ISS-0094/0095).** The
> internal resolver answers the **firewall natIp** (the LAN-side DNAT ingress),
> because its real consumer is the operator's *unmanaged* LAN devices, which can't
> route into the 10-net zones to reach caddy's DMZ host IP. Managed **10-net zone**
> clients do NOT use the shared resolver for these names: a zone consumer needing a
> caddy-fronted hostname server-side (e.g. forgejo/lunacycle → `auth.<domain>`) gets
> a celilo-injected `/etc/hosts` pin to caddy's DMZ ingress instead. See
> [[v2/INTERNAL_DNS_SPLIT_HORIZON_RECONCILE.md]] Decision 3.

```
   dns_registrar (namecheap)                dns_internal (technitium /
   real data:                               knot-unbound)
     secret.ddns_passwords = {                      ▲
       "example.net":  "…",                       │ reads
       "celilo.computer":"…"                        │
     }                                              │
        │                                           │
        │ computed ON ACCESS (not persisted)        │
        ▼                                           │
     $capability:dns_registrar.domain_list ─────────┘
       = ["example.net","celilo.computer"]
                                                creates a Primary split-
                                                horizon zone for EACH domain
```

## Resolved decisions

### D1. Computed variables, and `dns_registrar.domain_list`

The internal resolver needs the registrar's domain set. The first draft
weighed a stored capability-data snapshot (goes stale) vs. a live read
function (keeps a hard provider→provider coupling). The operator chose a
third path that's cleaner than both and generally useful: a **computed
variable**.

#### D1.1 The computed-variable concept (proposed framework mechanism)

**Decision:** introduce a first-class framework notion of a variable whose
value is **derived on access from other existing data, and never
persisted**. Today every `$self:` / `$system:` / `$capability:` value is a
stored row that something had to write. A *computed variable* is declared,
not written: the framework resolves it by running a declared derivation
over already-present inputs at the moment it's requested.

The defining properties:

- **Derived, not stored.** No row in `module_configs` / `capabilities` /
  `system_config`. Nothing to keep in sync; it cannot go stale because it
  is recomputed every access.
- **Pure + deterministic.** A computed variable is a pure function of its
  declared inputs (other config/secret/capability values). No side
  effects, no I/O beyond reading those inputs.
- **Declared in the manifest**, alongside the data it derives from, so the
  derivation is visible and reviewable (consistent with
  [[feedback-no-framework-magic]] — explicit, operator-visible, not hidden
  auto-injection).

**Declaration shape — a small expression DSL.** A computed variable is
declared with `type: computed` and a `value:` expression; the **result
type is inferred from the expression**, never declared. Declaring an
explicit result type (e.g. `type: array`) is deliberately *not* allowed —
it's a bug-factory, because a declared type can silently disagree with what
the expression actually produces. `type: computed` is the only signal the
resolver needs to know it must evaluate rather than read a stored value.

```yaml
provides:
  capabilities:
    - name: dns_registrar
      version: 4.1.0          # minor: additive computed field
      data:
        provider: namecheap
        # ... existing fields ...
      computed:
        - name: domain_list
          type: computed
          value: "keys(secret.ddns_passwords)"
          description: >-
            The set of domains this registrar manages, computed on access
            from the ddns_passwords secret keys. Not persisted.
```

**The DSL is constrained, not arbitrary code.** `value:` is parsed into a
call over an **allow-list of vetted functions** (see the table below) whose
arguments are variable references (`secret.*`, `self.*`, `system.*`,
`capability.*`) or nested allow-listed calls. It is *not* eval'd as code:
no arbitrary expressions, no I/O, no control flow — a parser builds an AST
and rejects anything outside the grammar. So it keeps the auditability of
named transforms while reading far more naturally than a `from:`/`derive:`
struct, and nested calls give chaining for free
(`unique(concat(self.a, self.b))`).

**Resolution & methodology:**

- **Where it resolves.** Computed variables plug into the existing
  variable-resolution pipeline so `$capability:dns_registrar.domain_list`
  (and by symmetry `$self:` / `$system:` computed values) resolve like any
  other reference — the consumer doesn't know or care that it's computed.
- **Type is inferred.** The resolver returns whatever the expression
  evaluates to; consumers and downstream validation see the real value.
  No declared-vs-actual mismatch is possible because the type is never
  declared.
- **Caching/invalidation.** Recomputed per access (per resolution pass); no
  persisted cache to invalidate. If a single resolution pass reads it
  repeatedly, memoizing within that pass is a permissible optimization, but
  the value never outlives the pass.
- **Cycle/error semantics.** Inputs must themselves be resolvable; a
  computed variable referencing a missing input is a hard resolution error
  (same class as a dangling `$capability:` today). Computed→computed
  references must be acyclic; the resolver detects and errors on cycles.
- **Secret-derived computed values** (like `domain_list` from
  `ddns_passwords`) must expose only the **non-sensitive projection** —
  here, the *keys* (domain names), never the password *values*. The
  function allow-list makes that distinction enforceable (`keys(secret.x)`
  is safe to surface; `values(secret.x)` is rejected — see the table).

#### The initial function set (v1)

The `value:` DSL calls functions from a fixed **allow-list**. Each takes
variable references and/or nested allow-listed calls as arguments. The v1
set:

| function | signature | result | secret-safe? |
|---|---|---|---|
| `keys(map)` | object/map | array of its keys | ✅ yes |
| `values(map)` | object/map | array of its values | ⚠️ rejected when arg is a *secret* |
| `map(list, field)` | array of objects + field name | array projecting that field | depends on field |
| `concat(a, b, …)` | arrays/values | one flattened array | inherits args |
| `unique(list)` | array | deduplicated array | inherits arg |
| `format(template, parts)` | template string + named parts | one interpolated string | depends on parts |

Functions **nest** — that's how chaining works
(`unique(concat(self.a, self.b))`), no special syntax needed. Result type
is whatever the outermost call produces; it is never declared.

Worked manifest examples:

```yaml
computed:
  # keys — the domain_list case. Keys of the ddns_passwords secret map.
  - name: domain_list
    type: computed
    value: "keys(secret.ddns_passwords)"
    # => ["example.net", "celilo.computer"]

  # values — values of a NON-secret map. (Rejected if arg is a secret.)
  - name: zone_labels
    type: computed
    value: "values(self.zone_names)"      # { dmz: "DMZ", app: "App" }
    # => ["DMZ", "App"]

  # map — project one field out of a list of objects.
  - name: upstream_ips
    type: computed
    value: "map(self.upstreams, ip)"      # [ {ip:"1.1.1.1"}, {ip:"8.8.8.8"} ]
    # => ["1.1.1.1", "8.8.8.8"]

  # concat + unique — nested calls give chaining for free.
  - name: all_domains
    type: computed
    value: "unique(concat(self.primary_domains, self.extra_domains))"

  # format — interpolate a string from named parts.
  - name: self_fqdn
    type: computed
    value: "format('{host}.{zone}', host=self.hostname, zone=system.primary_domain)"
    # => "dns-int.example.net"
```

The exact grammar for the `value:` DSL (lexer/parser, the function
allow-list, the secret-projection rules) and the resolver wiring are the
substance of the follow-on framework doc.

**This concept is bigger than DNS.** It's specified here because
`dns_registrar.domain_list` is its first consumer, but it should graduate
to **`v2/COMPUTED_VARIABLES.md`** as a standalone framework feature once
the shape firms up. This doc depends on it.

#### D1.2 Applying it: `dns_registrar.domain_list` → internal zones

- **Producer:** `dns_registrar` (namecheap) gains a computed
  `domain_list` (v4.1.0, additive/minor) derived from
  `Object.keys(ddns_passwords)`. The old "no `domains` array because no
  consumer reads it" comment stops being true — the internal resolver is
  the first consumer, and because it's computed there is no stored array
  to maintain.
- **Consumer:** each `dns_internal` provider reads
  `$capability:dns_registrar.domain_list` at deploy and creates a Primary
  split-horizon zone for **each** domain. Because the value is computed
  fresh, the list is never stale: when the registrar gains a domain (a new
  `ddns_passwords` key), the next `dns_internal` deploy/reconcile sees it
  immediately — no registrar re-registration step in between.
- **Idempotent + additive.** Zone creation is create-if-missing per domain
  (the existing role's "already exists → success" handling already models
  this), so re-running converges and newly-added domains just add zones.

This keeps the registrar↔internal relationship a **read of a computed
value**, not a hard capability dependency with deploy-ordering coupling.

### D2. Zone derivation by longest-suffix match

`registerRecord({host, zone?, ...})` currently defaults a missing `zone`
to the single configured `domain`. With multiple zones, the caller (e.g.
the `public_web` publish path) knows the *host* (`celilo.computer`) but
not which *zone* it belongs to.

**Decision:** if `zone` is omitted, the provider derives it by **longest
registered-zone suffix match** on `host` (`www.celilo.computer` → zone
`celilo.computer`; `app.example.net` → zone `example.net`), with a
**clear error if no zone matches** — replacing today's silent wrong-zone
attempt. This makes callers zone-agnostic and directly fixes the
motivating bug. (Mirrors the longest-suffix logic `dns_registrar`'s
`registerHost` already uses externally.)

### D3. No "primary internal zone"; managed hosts register in ALL zones

**Decision:** drop the "primary internal zone" concept entirely. A
celilo-managed host registers its internal A record in **every** managed
zone, not one designated primary. So `celilo-mgr` resolves as
`celilo-mgr.example.net` **and** `celilo-mgr.celilo.computer`; the
internal resolver's own self-record lands in every zone likewise.

This removes a defaulting concept the operator is deliberately moving away
from, and means a host is reachable under whichever managed domain a
client happens to use.

### D4. Split-horizon shadowing + forward-on-miss

A split-horizon zone **shadows** the public one: only hosts explicitly
added resolve internally; by default everything else in that zone
NXDOMAINs from the internal resolver rather than falling through to public
DNS. That means creating an internal zone for `celilo.computer` and adding
only `www` would break internal resolution of `mail.celilo.computer` (even
though it resolves publicly).

**Decision:** internal zones are **authoritative + forward-on-miss** —
names not explicitly registered fall through to the upstream/public
resolver instead of NXDOMAIN. Registered hosts get the LAN IP
(split-horizon); everything else still resolves normally. Implementation
detail to confirm against Technitium's per-zone forwarder/APP options and
knot-unbound's equivalent during build.

Forward-on-miss is also the safety net that makes any gap in D5's
auto-registration harmless: an unregistered internal name resolves to the
public IP rather than breaking.

### D5. Auto-register every celilo-deployed system, via the event bus (in scope)

**Decision (in scope):** every celilo-deployed system gets an internal A
record automatically, and the wiring is **event-driven** — the
`dns_internal` provider *subscribes* to system-lifecycle events on the
celilo event bus rather than the deploy pipeline calling it directly. This
makes the internal resolver the live inventory of all celilo-managed hosts,
and keeps the producer (the deploy/teardown path) decoupled from the
consumer (whichever `dns_internal` provider happens to be deployed).

**Why events, not a pipeline hook.** The earlier draft proposed hooking
registration into `module-deploy` directly, which raised "where exactly in
the pipeline?" The event bus dissolves that question: the deploy path just
*announces* what happened; any interested module reacts. This is the
pattern celilo already uses — `apps/celilo/src/services/celilo-events.ts`
emits hierarchical lifecycle events (e.g. `deploy.completed.<module>`), and
modules already subscribe declaratively via `module-subscriptions.ts` (the
same mechanism behind `on_upstream_publish` self-update). So this is an
established shape, not new plumbing.

**The flow:**

- **Net-new events (this design defines them):** `system.created` and
  `system.destroyed`, emitted by the deploy/teardown path when a *system*
  (a machine or container-service instance hosting a deployment) comes up
  or is torn down. Payload carries at least `{ hostname, target_ip }`.
  Today's closest signal, `deploy.completed.<module>`, is *module*-scoped;
  a host's create/destroy is the right granularity for DNS, hence the new
  system-scoped events. They follow the existing dotted-type +
  glob-subscription convention (`packages/event-bus/src/pattern.ts`).
- **Subscriber:** each `dns_internal` provider declares a subscription
  (e.g. `system.created` / `system.destroyed`, namespaced
  `<provider>.<sub>` per `module-subscriptions.ts`). On `system.created` it
  registers the host's A record into **every** managed zone (per D3); on
  `system.destroyed` it **deregisters** those records. No stale entries.
#### The end-to-end story (enumerated), and why the work splits as it does

Walk a concrete sequence — caddy, authentik, celilo-website already
deployed; technitium (a `dns_internal` provider) deploying now:

1. caddy/authentik/website each emitted `system.created.<module>` at
   deploy. **Critically, deliveries are bound at EMIT time** —
   `bus.materializeDeliveries` (packages/event-bus/src/bus.ts) looks up
   subscribers whose pattern matches *right then* and inserts a `deliveries`
   row per match. At that moment **no `dns_internal` provider existed**, so
   **zero deliveries were created.** The events sit inert in the `events`
   table (swept after `eventsRetentionDays`, default 30) and are **never**
   retroactively delivered to a subscriber that registers later. → A late
   provider does NOT see past systems. This is precisely why **backfill is
   structural, not optional**, and why it can't be "replay old events"
   (they have no deliveries; re-emitting *is* the backfill).
2. technitium finishes deploying and emits `system.created.technitium`.
   technitium's manifest subscription (registered at its import) matches, so
   a delivery row IS created this time.
3. A **dispatcher** (the `celilo events` daemon, or the e2e harness's
   dispatcher — L6) claims the pending delivery and runs the subscription
   handler. On a daemonless deploy nothing runs the handler until a
   dispatcher exists — hence L6.
4. **The handler runs the provider's own `on_system_event` hook with full
   injected context.** This is the key correction to an earlier worry that a
   handler "can't reach its DB/secrets": a *bare* subprocess can't, but
   celilo's hook executor (`runNamedHook`, src/hooks/run-named-hook.ts)
   **injects** the module's decrypted secrets + config map + capability
   functions — exactly as `on_install` gets them. So the technitium hook
   receives its own `dns_internal` capability and its own `tsig_key`/
   `api_token` **without importing celilo backend.**

**The division of labour (decided 2026-06-01):**

- **celilo owns what only it can know** — *which* module provides
  `dns_internal`, and the *host inventory* for backfill (enumerating every
  deployed system's hostname/IP is cross-module orchestration data no single
  module can see). A thin backend bridge (`celilo internal-dns
  handle-event`, invoked by the subscription) reads the event, finds the
  provider, and calls its `on_system_event` hook — once for the event's
  host, or once per existing host when the provider itself just deployed
  (backfill).
- **the module owns the DNS mechanics** — each provider ships an
  `on_system_event` hook that, given `{hostname, targetIp, op}` as injected
  inputs, uses its **own injected** `registerRecord`/`deleteRecord` across
  its **own** zone set (`domain` ∪ `managed_domains`, both already in its
  injected config from the multi-zone work). The hook never enumerates
  systems and never touches the DB directly.
- **System identity is namespaced under `infra` (ISS-0101):** the hook
  registers `<hostname>.infra.<zone>`, NOT `<hostname>.<zone>`. The bare form
  shared a namespace with public_web service hostnames — a caddy host named
  `www` wrote `www.<domain>` → caddy's DMZ IP, clobbering the natIp record LAN
  devices need. The `infra` label keeps system identity (container IPs, operator
  convenience) disjoint from public service FQDNs (natIp, owned by public_web).
  Nothing resolves these records programmatically; they're for operators
  (`ssh caddy.infra.<domain>`). See
  apps/celilo/designs/SYSTEM_DNS_INFRA_NAMESPACE.md.

This keeps "how to put a host into DNS" in the module (where the operator
expects DNS logic to live) while leaving "which systems exist / who's the
provider" in celilo. The earlier draft put *all* of it in a backend command
(`internal-dns-register.ts`); that's superseded — the registration mechanics
move into the module hook, the bridge keeps only provider-lookup + host
enumeration.

- **Zone set (in the hook):** `domain` ∪ `managed_domains` from the hook's
  own injected config (D3) — `managed_domains` is the registrar's computed
  `domain_list`, imported at generate time. No `buildResolutionContext` call
  needed in the hook; celilo already resolved it into config.
- **Where interest is declared (decided): per-module manifest, not the
  capability contract.** This reuses today's machinery with **zero
  framework changes** — `module-subscriptions.ts` already reads a module's
  manifest and calls `bus.subscribe(...)` at install/deploy (the same path
  behind `on_upstream_publish` self-update). So technitium and
  knot-unbound each declare the `system.created`/`system.destroyed`
  subscription in their own manifest; the `dns_internal` capability
  contract does **not** auto-register it. Trade-off accepted: a *future*
  `dns_internal` provider could forget to subscribe, since nothing enforces
  it — promoting the subscription into the capability contract (so
  providing `dns_internal` *implies* the handlers) is recorded as a
  possible later hardening, not built now. What *is* net-new here is only
  the emission of the two `system.*` events from the deploy/teardown path
  and the handler scripts themselves; the subscribe-from-manifest wiring is
  free.
- **Idempotent both ways:** registering an existing record is an overwrite
  no-op; deleting an already-gone record is a no-op (the existing
  `deleteRecord` "already gone → success" handling already models this) —
  which also makes the bus's at-least-once delivery / retry semantics safe.
- **No hard coupling:** if no `dns_internal` provider is subscribed, the
  events are simply emitted and unconsumed — the deploy doesn't block or
  fail. Registration requires the zones from D1 to exist; a provider that
  receives `system.created` before its zones are built relies on the same
  idempotent create-if-missing path.

## Considered and rejected

- **DHCP-driven host naming / technitium-as-DHCP server.** The operator
  is not using DHCP through Celilo (YAGNI). The technitium role today
  actively *disables* DHCP scopes ("DNS-only mode") and only *consumes* an
  external `dhcp_server` (greenwave) to set the DNS option handed to
  clients — that stays as-is. No lease→DNS registration.
- **Internal-only ("unowned") domains** (e.g. `celilo.green`, a `.local`
  TLD with no registrar counterpart). Cut for now — internal zones are
  created only for registrar-managed domains. Revisit if a name with no
  public domain is ever genuinely needed.
- **A "primary internal zone" hint.** Replaced by D3 (register in all
  zones).
- **Reverse zones (PTR / `in-addr.arpa`).** YAGNI without DHCP PTR needs.
- **TLD-collision validation/guardrails.** Moot once internal-only domains
  are cut; only registrar-managed (i.e. real, owned) domains get internal
  zones.
- **Stored snapshot / live read-function for the domain set** (the first
  draft's D1a / D1b). Superseded by the computed-variable approach (D1):
  no stale snapshot, no provider→provider coupling.

## Implementation plan

1. **Computed-variable mechanism.** Add computed-variable support to the
   manifest schema + variable-resolution pipeline: the `value:` DSL
   (lexer/parser, function allow-list, inferred result type, secret-safe
   projection enforced). Spin `v2/COMPUTED_VARIABLES.md` for the general
   mechanism.
2. **Registrar producer.** namecheap declares computed `domain_list`
   (v4.1.0) from `Object.keys(ddns_passwords)`.
3. **Multi-zone creation — BLOCKED on a framework change (verified 2026-05-31).**
   Getting the `domain_list` to zone-creation needs framework work no matter
   which route; two gaps were verified in the code:

   - **Gap A — array capability-vars can't reach Ansible host_vars.**
     `buildHostVars` (inventory.ts) only emits what's in `module_configs`,
     and the sole writer of capability-derived values there —
     `applyDeclarativeDerivations` — explicitly skips non-string types
     (`declarative-derivation.ts`: `if (variable.type !== 'string') continue`).
     Every existing `source: capability` var in the fleet is `type: string`.
     So the original "Ansible role loops over a `domains` array var" is blocked.

   - **Gap B — computed markers aren't evaluated in the capability *data*
     path.** Step 1's marker evaluation lives only in `resolveVariable`
     (template resolution). `buildResolutionContext` builds its capability
     map via `resolveSelfRefsInObject` (context.ts), which does NOT evaluate
     computed markers. The promising `variables.imports` route
     (generator.ts) reads straight from that map, so it would get the raw
     `{__celilo_computed__: "keys(...)"}` marker, not the array.

   The two viable fixes, to choose at implementation time:
   - **(i) Evaluate computed markers during context-build** (context.ts), so
     `context.capabilities[name].domain_list` is the real array everywhere.
     Then `technitium` declares `variables.imports: domain_list from
     $capability:dns_registrar.domain_list` (the imports path already writes
     non-string values to `module_configs` → host_vars), and the Ansible role
     loops over it. Most faithful to the original design; smallest module-side
     change; one well-scoped framework edit (+ the host_vars array already
     works via imports, so Gap A is moot on this route).
   - **(ii) Hook-based zone creation:** evaluate `domain_list` at hook time
     and create zones via the Technitium HTTP API in TypeScript. Avoids
     Ansible entirely but still needs a hook-context way to resolve a
     capability-data reference (hooks receive the capability *function*, not
     arbitrary data).

   **Recommendation: (i)** — it reuses the existing imports→host_vars
   machinery and is one clean, testable framework edit. Either way, this is
   a framework change to scope deliberately, not a module-only edit; do it as
   its own step after committing the green 1/2/4 foundation.
4. **Zone derivation (D2).** Update `dns-internal-functions.ts`
   `registerRecord`/`deleteRecord` to longest-suffix-match the zone when
   omitted, with a hard error on no match.
5. **Register-in-all-zones (D3).** The internal resolver's self-record
   (and any host record it manages) is written into every managed zone.
6. **Forward-on-miss (D4).** Configure each internal zone authoritative +
   forward-unknown-upstream (confirm exact Technitium / knot-unbound
   settings).
7. **Auto-register deployed systems (D5).** Built in layers:
   - **L1 (done):** `system.created` / `system.destroyed` events in
     `services/celilo-events.ts`.
   - **L2 (done):** emit them from the deploy-success / teardown paths;
     host/IP via the extracted `services/system-identity.ts`.
   - **L3 (done):** backend worker `celilo internal-dns handle-event`
     (`cli/commands/internal-dns.ts` → `services/internal-dns-register.ts`):
     reads the event, registers/deregisters across all managed zones, with
     provider-self-deploy backfill. The capability is injected so the
     orchestration is unit-tested without the disk-backed loader.
   - **L4 (next):** `subscriptions:` blocks + thin shell handlers in
     technitium and knot-unbound, pointing at the L3 command.
   - **L5:** cut over — remove the inline direct-call `dns-auto-register.ts`.
   - **L6:** run an events dispatcher in the e2e harness so the emitted
     events deliver during a daemonless test (otherwise the technitium e2e's
     `dig dns-int.<domain>` assertion regresses).
8. **celilo-mgr application.** Wire celilo-mgr as the internal DNS core on
   the real network ([[v2/CELILO_MGMT_MIGRATION.md]]).
9. **Tests** — see below.

## Testing strategy

- **Unit:** computed-variable resolution — `keys` transform, secret-safe
  projection (keys exposed, values never), missing-input error, cycle
  detection, recompute-per-access (no stale cache).
- **Unit:** `dns-internal-functions.test.ts` — longest-suffix zone
  derivation (multi-zone, no-match error, explicit-zone bypass).
- **e2e (cele2e):** the simulator already models split-horizon
  (`comcast-resolver` public vs internal resolver). Extend the technitium
  pipeline test to:
  - configure a `dns_registrar` with **two** domains,
  - deploy the internal resolver, assert **both** Primary zones exist
    (sourced from the computed `domain_list`),
  - register a record for a host in the *second* domain (the exact
    motivating-bug path) and assert it lands in the right zone,
  - resolve the name from inside the network → LAN IP; from the public
    side → firewall IP,
  - resolve an *unregistered* name in a managed zone and assert
    forward-on-miss returns the public answer (D4),
  - deploy a module and assert its host auto-registers in every managed
    zone; remove it and assert the records are gone (D5).
- Respect the e2e inviolable rules (no RFC1918 leaks past the public
  boundary; internal zone returns LAN IP only to internal clients).

## Critical files

**Reference (read):**
- `modules/technitium/manifest.yml` — single required `domain` var;
  `dns_internal` provider; `dhcp_server` optional-consume (stays).
- `modules/technitium/scripts/dns-internal-functions.ts` —
  `registerRecord`/`deleteRecord`, single-zone defaulting (→ D2).
- `modules/technitium/ansible/roles/technitium/tasks/main.yml` —
  single "Create primary internal zone" task; DHCP scopes *disabled*;
  forwarders with `dnssecValidation=false`; the `@psbanka 2026-04`
  deferral comment.
- `modules/knot-unbound-internal/` — the *other* `dns_internal` provider;
  must implement the same multi-zone contract.
- `modules/namecheap/manifest.yml` — `dns_registrar` v4.0.0; managed
  domains derived from `ddns_passwords` keys (→ D1 producer).
- `packages/capabilities/src/dns-registrar.ts` — `RegisterHostRequest`
  (`fqdn`, optional `ip`), `DnsRegistrarCapability.registerHost`.
- `packages/capabilities/src/dns-internal.ts` — `DnsRecordRequest`
  (`host`, optional `zone`, `type`, `value`), `DnsInternalCapability`.
- variable-resolution pipeline (`$self:` / `$system:` / `$capability:`
  resolver) — where computed variables plug in (→ D1).

**To modify:**
- manifest schema + variable resolver — computed-variable support.
- `modules/namecheap/` — declare computed `domain_list`.
- `modules/technitium/` and `modules/knot-unbound-internal/` — multi-zone
  loop; register-in-all-zones; forward-on-miss; drop single-`domain`
  requirement.
- `modules/technitium/scripts/dns-internal-functions.ts` — longest-suffix
  zone derivation.
- module-deploy lifecycle — auto-register / deregister (D5).

## Related

- [[v2/CELILO_MGMT_MIGRATION.md]] — celilo-mgr becomes the internal DNS
  core; this design should be production-ready before that cutover.
- `v2/COMPUTED_VARIABLES.md` — **to be written**; the general
  computed-variable mechanism D1 introduces.
- [[v2/NETWORK_CONFIG_TO_FIREWALL.md]] — zone discovery / progressive
  disclosure; internal DNS lives in the `internal` zone first. Phase 3
  already does a `dns_internal` handoff (deploying knot-unbound-internal
  repoints system `dns.primary` at it).
- [[project-progressive-zone-disclosure]] — zones unlock as modules
  provide them; DNS naming follows the same disclosure model.
- [[project-box-always-has-internet]] — internet is a given; relevant to
  D4 forward-on-miss.
- [[feedback-no-framework-magic]] — computed variables declared in the
  manifest (explicit, reviewable) over hidden auto-injection.
- `modules/caddy` / `packages/capabilities/src/public-web.ts` —
  `publishStaticSite` calls `dns_internal.registerRecord`; the consumer
  that surfaced the motivating bug.
