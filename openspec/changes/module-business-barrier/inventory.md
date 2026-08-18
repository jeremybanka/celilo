# Inventory: celilo core holding module business (celilo#846)

Audit only. Nothing here is refactored — each row carries a recommendation for the
operator to rule on.

## The test applied to each row

A row is **legitimately celilo** when it answers a question *only celilo can
answer*: who asked for what, who owns it, when does it die, does it still exist.
Cross-module bookkeeping.

A row **belongs to the provider** when it models the provider's own configuration
— the thing the provider would still need if celilo were not brokering it. The
tell is a column, function, or branch that only makes sense once you know the
implementation: `websocket`, `content_hash`, `iptables-save`, `/srv/www/<slug>`,
port `9000`.

The precedent for what "belongs to the provider" looks like in practice is
`openspec/changes/wireguard-manager/` D2 — the provider stores its own domain
objects in `module_configs` under a key of its own, and core grows nothing.

Several rows split cleanly down that line: the *claim* is celilo's, the *body* of
the record is the provider's. Those are marked **split** and say where the cut
goes, because migrating them wholesale would lose the attribution celilo actually
needs (this is what made `dns_registration_consumers` necessary in the first
place — see #626 and design D5).

## Verification of the starting ground

    capName === '  branches in capability-loader.ts   6   (as briefed)
    web_routes mentions in schema.ts                  2
    capability-named services matching the pattern   14

Ground has not moved. The search below extends past the briefed list into
`templates/`, `variables/`, `manifest/`, the CLI command tree, and
`packages/capabilities` — all of which hold more.

---

## Re-validation — 2026-08-18, against `main` @ `3fe89265`

63 commits landed between the audit and this re-check, including both halves of
celilo#847 and the whole of `wireguard-manager`. Every row was re-measured.

**The pattern regrew during the audit, in the PR that was fixing it.**

The `capName === '...'` count went **6 → 7**. The new one is
`capability-loader.ts:394`:

```ts
if (capName === 'firewall' && consumingModuleId === capability.moduleId) {
  result.firewall_registry = result[capName];
}
```

It landed in `baf2c70d` — celilo#847 part 1, *the commit whose stated purpose was
to delete the one hardcoded capability call from core*. That change removed
`cleanupWebRoutesForModule` and added a new capability-name branch in the same
diff. Nobody was careless; a provider-view injection is a reasonable thing to
want, and it is the exact mirror of the `web_routes` view at L9.

This is the strongest evidence in the audit for the gate, and it is worth more
than the argument was: "each addition looks reasonable on its own" now has a
dated receipt, from the most safety-conscious change in flight.

`CAPABILITY_MODULE_MAP` also grew 11 → 13 (`private_web`, `control_plane_vpn`).

**What moved**

| Row | Status |
|---|---|
| S1 `web-route-cleanup.ts` | **Closed.** Deleted by celilo#847. Replaced by `services/consumer-cleanup.ts`, which is generically named and contains no capability names — the pattern working correctly. |
| X2 hook-name lists | **Half closed, and the interesting half remains.** celilo#847's D9 consolidated the four hand-maintained lists into one `HOOK_NAMES` in `@celilo/capabilities`, with `satisfies Record<HookName, …>` making the type-checker enforce it bidirectionally. That is a rung-3 barrier and it is well done — the drift problem (celilo#821) is genuinely solved. The *closed list* question is untouched: `on_consumer_removed` still had to be added to core to ship, so a provider still cannot declare a capability hook without a core release. |
| L10 `CAPABILITY_MODULE_MAP` | Grew by 2. |
| Loader branches | Grew by 1 (above). |

**What did not move**: every table T1–T9 present, no new tables. X1
(`well-known.ts`) unchanged — `provider: 'namecheap'` at :86, `port: 9000` at
:140. X8 `public-web.ts` still 1029 lines. All three CLI verbs present. Services
S2–S13 all present.

**Net**: 49 rows total (9 tables, 17 services, 12 loader sites, 11 beyond the
brief). One closed (S1), one added (L12), one new (X11) — **48 open**. The audit
stands.

---

## 1. Tables (`apps/celilo/src/db/schema.ts`)

| # | Table | Recommendation | Reason |
|---|---|---|---|
| T1 | `web_routes` (:542) | **belongs to the provider** (split: keep the claim) | `type`, `target_port`, `websocket`, `content_hash` are reverse-proxy configuration. Core never reads them except to hand them back to caddy. The only celilo-owned fact in the row is `module_id` — who owns this route — which is what #847's consumer-cleanup hook needs. |
| T2 | `port_forwards` (:580) | **belongs to the provider** (split: keep the claim) | One row = one DNAT rule, keyed by `firewall_ip`. The schema comment's argument for shared-core ("any firewall provider reconciles against the one canonical store") is really an argument about the *chain* — see L4; it does not require celilo to own the rule body. |
| T3 | `trusted_sources` (:636) | **belongs to the provider** (split: keep `registered_by`) | Same shape as T2. `registered_by` exists precisely because "reach into every tier must never be anonymous" — that is celilo's attribution question and should survive the migration. The subnet+firewall pair is the firewall's ruleset. |
| T4 | `dns_registrations` (:682) | **legitimately celilo** | The strongest counter-example in the schema. It records which module asked for which name and *deliberately stores no address* — that restraint is the fix for #626. A claim ledger, not DNS configuration. Keep as-is; it is the model the other tables should be measured against. |
| T5 | `dns_registration_consumers` (:725) | **legitimately celilo** | A set of consumers per claim is exactly the cross-module lifecycle question ("die when the last consumer goes"). No provider could own this; it spans providers by construction. Keep. |
| T6 | `dns_internal_records` (:779) | **belongs to the provider** (split: keep the claim) | Contrast with T4, which it claims to mirror: it stores `ip` AND `zone_routable_ip`, and the comment says the latter "is the durable desired-state the resolver's view config is reconciled from". That is resolver configuration living in celilo's schema. The doctor check that reads it (S12) can ask the provider instead. |
| T7 | `public_dns_evidence` (:759) | **legitimately celilo** | Counts consecutive undetermined probe runs per subject. This is the audit subsystem's own state about its own ability to observe — no provider's domain. Keep. |
| T8 | `capabilities` (:138) | **legitimately celilo** | The registry of who provides what. This is the brokering table; everything else in this section exists because it was not enough on its own. Keep. |
| T9 | `module_configs` (:116) | **legitimately celilo** | Generic per-module key/value, already carries arrays and objects, already backed up per module. This is the destination for T1/T2/T3/T6 under the D2 precedent. Keep. |

---

## 2. Services (`apps/celilo/src/services/`)

| # | Service | Recommendation | Reason |
|---|---|---|---|
| S1 | ~~`web-route-cleanup.ts`~~ | **CLOSED 2026-08-18** | Was: deletes routes on removal, then SSHes the provider host and `rm -rf`s `/srv/www/<slug>` — core knowing caddy's on-disk layout. Deleted by celilo#847; `services/consumer-cleanup.ts` replaces it with no capability names in it. |
| S2 | `public-web-republish.ts` | **belongs to the provider** | Encodes "a caddy redeploy destroys `/srv/www`, so re-run every static consumer's `on_install`". A real problem, but the knowledge is caddy's. Generalise to a provider-declared "after my deploy, my consumers must re-assert" signal — other providers have the same failure and get no help today. |
| S3 | `dns-provider-backfill.ts` | **split** | Its own header states the correct division ("celilo owns host inventory, the module owns DNS") and then violates it with `isDnsInternalProvider`. The generic half — replay the events a late-deploying subscriber missed — is a real core primitive worth naming. The `dns_internal` gate is not. |
| S4 | `dns-registrations.ts` | **legitimately celilo** | Writer + loader wrapper for T4. Follows T4. The loader-side wiring is L5. |
| S5 | `dns-internal-records.ts` | **belongs to the provider** | Follows T6. |
| S6 | `trusted-sources.ts` | **split** | The store follows T3. But `TRUSTED_SUBNETS_CONFIG_KEY = 'firewall.trusted_subnets'` (:84) is an operator-facing system-config key named after a capability — an operator declaring "this subnet is trusted" is stating a fact about the *network*, not about iptables. Recommend keeping the operator list as celilo network config, renamed for the network model. |
| S7 | `port-forwards.ts` | **belongs to the provider** | Follows T2. |
| S8 | `firewall-reach.ts` | **belongs to the provider** | The deepest instance in the audit: core shells `iptables-save` to a remote box and parses the output. Not merely capability-specific — *implementation*-specific. A greenwave-only fleet gets nothing from this file. |
| S9 | `audit/trusted-sources.ts` | **belongs to the provider** | Parses live iptables rules and compares them to celilo's composed set. Remediation strings name `celilo system config set firewall.trusted_subnets` and the wireguard module by name. |
| S10 | `audit/interface-classification.ts` | **belongs to the provider** | Firewall interface classification, mirrored in `packages/capabilities/src/interface-classification.ts` (P4). |
| S11 | `public-dns-probe.ts` | **legitimately celilo** | Deliberately uses an off-fleet resolver and a third-party echo service, and `assertOffFleetResolver` *refuses* to use the fleet's own. This is celilo checking an external fact about the fleet, not the registrar's domain. Keep. |
| S12 | `fleet-checks.ts` → `checkServiceDns` | **belongs to the provider** | Reads the T6 ledger and asserts records point at the firewall natIp. Follows T6. |
| S13 | `zone-policy.ts` | **split** | Zone enforcement is a security policy celilo legitimately owns. The hardcoded `ZONE_REQUIREMENTS = { public_web: 'dmz' }` is not — a module already declares `requires.system.zone`. Also note it **duplicates** `capabilities/well-known.ts:validateZoneRequirement` with a different table; two hand-maintained copies of the same policy is a defect in its own right. |
| S14 | `celilo-events.ts` → `emitWebRoutesChanged*` (:180-261) | **belongs to the provider** | A capability-named event type (`public_web.routes_changed`) plus a core helper that blocks until caddy confirms reconcile. The blocking-reconcile mechanism is generic and worth keeping; naming it after one capability is not. |
| S15 | `infrastructure-selector.ts` → `isFirewallModule` (:96) | **belongs to the provider** | Core hardcodes "modules providing `firewall` require a machine with `role: router`". That is a placement requirement the manifest should declare (`requires.system.role`), like every other placement requirement. |
| S16 | `module-deploy.ts` :441, :498 | **belongs to the provider** | Two more copies of the same `cap.name === 'firewall' ? 'router' : undefined` decision. Fixing S15 removes all three. |
| S17 | `audit/services-reachable.ts`, `audit/services-credentials.ts` | **legitimately celilo** | "Services" here means container services (Proxmox, DigitalOcean) — celilo's own infrastructure providers, not module capabilities. Listed to rule them out. |

---

## 3. Capability-loader branches (`apps/celilo/src/hooks/capability-loader.ts`)

| # | Site | Recommendation | Reason |
|---|---|---|---|
| L1 | `capName === 'firewall' ? buildPortForwardStore(db)` (:357) | **belongs to the provider** | Injects T2's store. Falls out when T2 moves. |
| L2 | `capName === 'firewall' ? loadFirewallZones(db)` (:358) | **split** | Zone tiers and subnets are celilo's network model, legitimately. Injecting them by capability name is not — a provider should declare that it consumes the network model. |
| L3 | `capName === 'firewall' ? buildTrustedSourceStore(...)` (:361) | **belongs to the provider** | Injects T3's store. Falls out when T3 moves. |
| L4 | `capName === 'firewall' && allProviders.length > 1` → chain (:249) | **split** | Multi-provider chaining is a genuine composition primitive core should own. That only `firewall` can use it is the problem: make "this capability chains" a manifest declaration rather than a name check. |
| L5 | `if (capName === 'dns_registrar')` → `withDnsRegistrationLedger` (:304) | **split** | The ledger (T4) is legitimately celilo, so *something* must wrap the interface. The branch should be driven by the provider declaring "record my registrations", not by core matching a string. |
| L6 | `if (capName === 'dns_internal')` → `withDnsInternalLedger` (:307) | **belongs to the provider** | Follows T6. |
| L7 | `capabilityName === 'firewall'` in `buildCapabilityInterface` (:616) | **belongs to the provider** | Constructs iptables's exact legacy factory signature — `createFirewall(config, store, upstream, logger, trustedStore, networks)` — in core, including which config keys it reads. The file's own comment concedes this is the last legacy adapter. |
| L8 | the whole `public_web` framework block (:378-579) | **belongs to the provider** | ~200 lines, and the largest single item in the audit. Core reads caddy's `hostnames` config, derives the registrar's managed domains through **three** fallbacks including namecheap's `Object.keys(secret.ddns_passwords)` shape, builds route ops, and owns the reconcile-and-wait error text. `private_web` exists as a sibling capability (`packages/capabilities/src/private-web.ts`) specifically because this block could not express "no public ingress" — the leak in #840 is downstream of this block. |
| L9 | `result.web_routes = routeView` when consumer is the provider (:569) | **belongs to the provider** | Core hands caddy a read-only view of caddy's own route table. Disappears with T1. |
| L10 | `CAPABILITY_MODULE_MAP` (:73) | **belongs to the provider** | A hardcoded table of capability → script path → legacy factory name for eleven capabilities. A module already names its own scripts in its manifest; core should read that. Note there is already a recurrence gate for this one (`hooks/capability-map-coverage.test.ts`) — it enforces that the hand-maintained table stays complete rather than removing the need for it. |
| L11 | `resolveFirewallNatIp` (:146), `resolveCaddyZoneIp`, `loadTrustedSubnets` | **belongs to the provider** | Exported helpers that reach into a named provider's config keys (`nat_ip`, `firewall_ip`) from core. Imported by S3, S8, and `templates/`. |
| L12 | `capName === 'firewall' && consumingModuleId === capability.moduleId` → `firewall_registry` (:394) | **belongs to the provider** | **NEW — landed after the audit, in celilo#847's own commit `baf2c70d`.** The provider-view mirror of L9. Its existence is the argument for the gate: the pattern regrew inside the change that was removing an instance of it. |

---

## 4. Beyond the briefed list

These were found by extending the search into areas the brief marked unexplored.

| # | Site | Recommendation | Reason |
|---|---|---|---|
| X1 | `capabilities/well-known.ts` (whole file) | **belongs to the provider** | Much larger than the briefed `provider: 'namecheap'` (:86). The file hardcodes, for six capabilities: a `canonical_hostname` (`www`, `dns-reg`, `auth`, `db`, `dhcp`), a `required_zone`, and a `data_schema` carrying literal ports — `443`, `53`, and `9000`, which is authentik's port specifically. Core cannot name a capability's port without knowing which implementation provides it. The file's own header calls itself "hardcoded registry (extensibility deferred to future)". |
| X2 | `manifest/schema.ts` hook-name enum (:642-682) | **belongs to the provider** | The lifecycle-hook object is `.strict()` and enumerates capability-specific hooks by name: `reconcile_routes` (caddy), `refresh_registrations` (registrar), `reassert_dhcp_dns` (dhcp), `reconcile_clients`, `on_system_event` (resolver). A provider cannot add a capability hook without a core release and a `@celilo/cli` publish. This is the structural reason the pattern regrows. |
| X3 | `variables/context.ts` :588 `lxc_nameserver` | **split** | An LXC needs a resolver at birth — legitimately celilo. Reaching into `capabilitiesMap.dns_internal.server.ip` by name, and stripping a CIDR suffix because technitium's value carries one, is not. The capability data is already generic; the special case should read a declared field. |
| X4 | `templates/generator.ts` → `ensureDnsIngressIp` (:676) | **legitimately celilo** | Listed because it looks like a violation and is not. The module *declares* a `dns_ingress_ip` infrastructure variable and core allocates from IPAM — declaration-driven, exactly the target shape. Only the error string (:700) names `dns_internal`. Worth citing as the model for fixing X3. |
| X5 | `cli/commands/dns.ts` — `celilo dns registrations` | **legitimately celilo** | A view over T4, which is celilo's ledger. Keep, but it should not survive T6's migration unchanged. |
| X6 | `cli/commands/firewall-interface-list.ts` — `celilo firewall interface list` | **belongs to the provider** | A top-level CLI verb named after a capability, backed by S8/S10. |
| X7 | `cli/commands/token.ts` — `celilo token add/list/rm` | **belongs to the provider** | A top-level CLI verb that loads the `idp` capability and calls `create_token`/`list_tokens`/`revoke_token`. Core's help text names authentik. |
| X8 | `packages/capabilities/src/public-web.ts` (1072 lines) | **belongs to the provider** | `generateCaddyfile` renders caddy's complete configuration — site blocks, global options, SO_REUSEPORT admin-API notes — plus a 260-line `caddyfile.test.ts`. Shipped in the package every module bundles. This is caddy's product, versioned and released as framework. |
| X9 | `packages/capabilities/src/interface-classification.ts` | **belongs to the provider** | Firewall interface classification, duplicated at S10. |
| X10 | `packages/capabilities/src/*.ts` type/contract files (`dns-registrar`, `idp`, `notification`, `control-plane-vpn`, `dhcp-server`, `registry-publish`) | **legitimately celilo** | Interface declarations with zero implementation. A shared contract is what makes provider substitution possible; this is the package doing its job. Listed to draw the line: the problem is *implementation* in the shared package (X8, X9), not *contracts*. |
| X11 | `apps/celilo/src/secrets/generators.ts` :101-175 | **belongs to the provider** | Found only by lifting the `wireguard-manager` exclusion. Core generates `wireguard-key` and `tsig-key` secret formats, and `deriveSecret` shells **`wg pubkey`** — then, on failure, tells the operator to `brew install wireguard-tools`. Same shape as S8's `iptables-save`: core executing one provider's CLI, on the operator's machine. `tsig-key` is knot/technitium's format. A secret generator is a legitimate core primitive; knowing WireGuard's key algebra is not. |

---

## 5. Recurrence gate

The precedent already in the repo is `apps/celilo/src/policy/no-hand-built-ssh.test.ts`
— a scanner with a `BANNED` list, a sanity assertion that the scan actually ran,
and a failure message naming the fix. That shape is the right one here, with one
addition it does not need: an **explicit baseline of known violations**.

Proposed: `apps/celilo/src/policy/no-module-business-in-core.test.ts`

**Four** scans, one baseline file, one sanity test.

> Scans A/B were revised after a cold read by `celilo/module-barrier-gate`, which
> prototyped Scan B against the real tree and found that the version below this
> one **did not catch L12 — its own motivating example.** Every count in this
> section is measured, not estimated.

**Scan A — tables must declare an owner.** This is the operator's
`table_purpose.md` idea, moved into the schema so it cannot drift.

The instinct is right and it is the strongest idea in this section: forcing an
author to state a table's purpose moves the question to the moment of writing,
which is the only moment it is cheap. But a *separate file* describing tables that
live in `schema.ts` is a second hand-maintained copy — the exact defect this audit
indicts twice already (S13's duplicate zone table, celilo#821's four hook lists).
It would be stale within a quarter.

Put it in the schema as a machine-checkable tag. Every table already carries good
prose; none carries a declared owner:

```ts
/**
 * @owner celilo               — cross-module bookkeeping
 * @owner capability:firewall  — models one capability's domain
 */
```

Scan A asserts two things, instead of diffing a name allow-list:

1. **Every** `sqliteTable` has an `@owner` tag.
2. The **set** of `@owner capability:*` tables **equals the baseline** — not that
   none exist. Four exist today (T1, T2, T3, T6) and Phase 1 changes no behavior,
   so an assertion that core holds none would be red the day it lands.

Two properties an allow-list does not have:

- **A new table cannot be added without typing the word `capability:`** — which is
  the violation announcing itself, in the author's own hand, before review.
- **The 49 rulings become executable** rather than prose. This document stops
  being the source of truth and the schema starts being it. Tagging also forces a
  ruling on all **37** tables rather than the 9 this audit examined — the other 28
  were read and are core bookkeeping, with `routes` (alerting) the only one that
  looks like a violation and is not.

**Infra-provider columns: say why in the tag, not in this document.** Five
core-owned tables carry vendor-shaped columns — `module_systems.vmid` ("Proxmox
VMID"), `module_infrastructure.containerMetadata` ("VMID, droplet ID"),
`vmid_reservations`, and the closed `providerName` vendor lists on
`container_services` and `backup_storages`. Apply this document's own test and
`module_systems.vmid` fails it on the same grounds as `web_routes.websocket`.

They are still `@owner celilo`: S17's ruling holds — celilo's infrastructure
providers are not module capabilities, and there is no module ABI to break. But a
bare `@owner celilo` on those five reads as *"considered; vendor columns in core
are fine"* when what was decided was *"a different question, deliberately out of
scope"*, and a reader cannot tell those apart.

Do **not** add a third tag value for five tables that are not moving. Use the
free-text the tag format already has, per table:

```ts
/** @owner celilo — infra-provider columns; out of scope per S17, not blessed */
```

A reason written beside the table cannot drift from it. A sentence in this
document can, which is the entire argument for `@owner` in the first place.

**Parser notes.** Two anchoring traps, both measured against the whole file.

*Anchor on the `export const` line, not the table-name string.* `schema.ts` uses
two forms with no exceptions: **22 tables are single-line**
(`export const secrets = sqliteTable('secrets', {` — the const and the name share
a line) and **15 are multi-line** (the name is on the const line + 1). A parser
anchored on the name string therefore disagrees with every line citation in this
document on **15 of 37 tables**: `modules`, `module_configs`,
`capability_secrets`, `module_systems`, `web_routes`, `port_forwards`,
`trusted_sources`, `dns_registrations`, `dns_registration_consumers`,
`dns_internal_records`, `aspect_approvals`, `routes`, `escalation_steps`,
`monitors`, `alerts`. The `export const` line is also the line the `@owner`
docblock attaches to, so the parser wants that anchor regardless.

*Match on `sqliteTable(`, then walk back — never the reverse.* The regex that
checks this document's appendix (`^export const [A-Za-z]+ = sqliteTable\(`) must
**not** be reused by the gate, and the reason is the difference between the two
jobs rather than a flaw in the pattern. It requires column zero, the `export`
keyword, and a letters-only const name. In a checker each of those fails **loudly**
— a table it misses shows up as a short count and a visible diff row. In a gate
the identical miss fails **open**: a table the pattern does not match is simply
never required to carry an `@owner` tag, and nothing anywhere goes red.

The bar is low enough to trip by accident. `export const oauth2Tokens =
sqliteTable(` defeats it on the digit alone (verified: zero matches), and so does
a table declared without `export`.

So Scan A anchors on `sqliteTable(` — the token that is definitionally present —
and walks back to the declaration. **An unparseable declaration is a FAILURE, not
an absence.** This is the same principle as the sanity assertion that the scan ran
at all: the gate must be able to tell "nothing to check" from "could not check".

*A docblock is not always adjacent to its table.* `module_builds` (:290),
`backup_storages` (:820), `backups` (:844) and `module_operations` (:891) have
exported type aliases between the docblock and the `sqliteTable` call. A naive
"docblock immediately above" parser reports those four as missing a tag they
carry, and the natural author response is to paste a second docblock — worse than
the bug. Scan upward past non-blank, non-table lines.

**Scan B — capability names in core.** Take the names from
`KNOWN_CAPABILITY_NAMES` in `packages/capabilities/src/capability-registry.ts` —
not a second hand-written list (that is the defect in S13), and it is already
`satisfies`-checked against the registry interface so it cannot drift.

**The baseline key is `{file, capability, count}`, and the assertion is on the
count.** This is the difference between a working gate and a decorative one:
`capability-loader.ts` already carries 21 `firewall` hits, so at file+capability
granularity a 22nd is invisible — and the 22nd is exactly `baf2c70d`, the commit
this whole proposal is built on. A gate that cannot catch its own motivating
example is not a gate.

**Match these three forms** (stating the regex, because "string literal or object
key" is where an implementer silently guesses):

| form | example | row it catches |
|---|---|---|
| string literal | `capName === 'firewall'` | L1–L12 |
| object key | `public_web: 'dmz'` | S13, X1 |
| property access | `capabilitiesMap.dns_internal` | **X3** |

Property access is not optional: X3 (`variables/context.ts:588`) is a violation
this audit lists and the first two forms do not see it.

> **Corrected 2026-08-18, at implementation.** The figures previously here — *"98
> hits / 59 rows / 21 files; adding property access is 256 / 93 / 45"* — were
> wrong. The property-access measurement came from a probe script whose regex had
> been damaged by a careless `sed` edit: inside a template literal `\\.` had
> collapsed to `\.`, so the dot became a wildcard and `.firewall` matched *any
> character* followed by the word. That inflated the count roughly 2.3x, and the
> inflated number was reported and recorded without re-validating the edited
> script. Recorded rather than quietly replaced, because the shape of the mistake
> is the one this document keeps warning about: a measurement that cannot fail
> loudly is not a measurement.

Re-measured against `main` @ `111fbd77`, within the scan's real scope (i.e. after
the exclusions below, which is what the gate actually enforces):

| rule | hits | rows | files |
|---|---|---|---|
| literal + object key | 70 | 44 | 18 |
| **+ property access — what the gate uses** | **80** | **48** | **22** |

The delta is modest and it is the right four files: property access is the only
reason the gate sees `variables/context.ts` (**X3**), `cli/commands/token.ts`
(**X7**), and the two `services/alerting/` transport loaders. The conclusion
stands on those four files, not on the magnitude. The baseline only ever shrinks.

**Exclusions, both load-bearing:**

- `packages/capabilities/src/capability-registry.ts` — it contains every name
  twice by construction (interface key + array entry) — 13 rows carrying 26 hits,
  and they can never shrink: they are the definition, not the debt.
  `capability-contract.ts` stays baselined — it is a contract (X10) but it is not
  the name source, so watching it costs nothing.
- `apps/celilo/src/policy/**` — the gate's own baseline file lives there and
  contains all 13 names. Without this the gate fails on itself.

Excluding comments and tests. This is the scan that catches the `capName === '...'`
branches, `ZONE_REQUIREMENTS`, `WELL_KNOWN_CAPABILITIES`, `isFirewallModule`,
`public_web.routes_changed` and X3 — all of them, with one rule.

**Scan C — service filenames.** Fail on a new file **anywhere under
`services/**`** whose name contains a capability name, unless baselined.

**Recurse; do not name two directories.** Non-recursive over `services/` +
`services/audit/` gives 4 hits and recursive gives 5, and the extra one
(`alerting/notification-responder.ts`) is a false positive — celilo's own alerting
responder, unrelated to the `notification` capability. Narrowing the scan to dodge
that one baseline row would leave **five subdirectories unwatched**: `alerting/`,
`build-bus/`, `update/`, `storage-providers/`, `module-validator/`. `alerting/` is
precisely where a `notification`-capability leak would land. Trading a one-row
baseline for a five-directory blind spot is the wrong side of that deal.

**`notification` will produce standing noise in both B and C**, because it is a
capability name *and* an ordinary English word the alerting subsystem uses
constantly. Those baseline rows are permanent and are not debt — say so where
they are written, so the next reader does not try to pay them down.

**Scan D — provider-implementation literals.** Provider knowledge does not always
name the capability. **X11 has zero capability-name hits, is not a table, and is
not a service file — it is invisible to A, B and C**, and it is a row this audit
added on re-validation. Without Scan D the three scans cover 47 of 48, not 48.

Seeded with exactly three literals, each of which is a known-true violation in the
tree today:

| literal | catches |
|---|---|
| `iptables-save` | S8 `firewall-reach.ts` — core parsing a firewall's live ruleset |
| `wg pubkey` | X11 `secrets/generators.ts` — core shelling WireGuard's CLI |
| `/srv/www` | the caddy asset-layout class (S1's shape, S2) |

A real gate rather than a warning. Three known-true seeds plus a baseline has no
false-positive problem, and *"a gate nobody has seen fail is not a gate"* (Rule
7.6) is the argument this section makes everywhere else — a warning nobody fails
on does not survive it. Grow the seed list only with literals someone has seen in
a real violation.

**A worked example of the test discriminating.** Every ruling in sections 1-4
rules a table *against* core, which teaches the test poorly — what makes it
usable is a pair that looks identical and separates. `routes` (alerting) is the
near-mirror of `web_routes`: both are core storing a record that a provider module
consumes. They land on opposite sides, for exactly the stated reason.

| | `web_routes` → provider | `routes` → celilo |
|---|---|---|
| holds | `type`, `target_port`, `websocket`, `content_hash` | person, transport, address, severity floor, can-ack |
| what that is | proxy *implementation* config | *who celilo pages, and under what policy* |
| core reads it? | never — hands it back to caddy | yes, to decide who to page |

`routes.address` is the only column that looks provider-shaped, and it is the
*claim* half in this document's split language: the identity of a person on a
transport, not configuration of the transport. Its docblock already makes the T4
argument unprompted — addresses live in core precisely so adding a recipient does
not require redeploying the transport, and signal-cli holds one credential, its
own registration.

**The baseline is the mechanism, not a concession.** Every row in sections 1-4
above goes in it on day one, with its recommendation and a pointer back here. The
gate then enforces *monotonic improvement*: the file may shrink without ceremony
and may only grow with a justification a reviewer sees. That is what makes it
survivable — a gate that demands the migration happen first will be deleted
before the migration lands, which is how this regrew the first time.

**What it still will not catch**, stated plainly rather than implied — this list
is shorter than it was, because the cold review moved X3 into Scan B and X11 into
Scan D:

- A capability-specific table with a *generic* name (`ingress_rules` rather than
  `port_forwards`), tagged `@owner celilo` by a hurried author. Scan A forces the
  claim; it cannot check the claim is true. That residue belongs to review, and it
  is smaller than a silence — an asserted claim is reviewable.
- Provider knowledge expressed as a literal nobody has seen yet. Scan D is seeded
  from known violations by design; it is a ratchet, not a predictor.

**Coverage: 48 of 48 open rows are in scope of some scan**, which was not true of
the three-scan version.

**Where this sits, and what would beat it.** Controls come in strengths:
(1) convention, (2) a scanner, (3) type-level impossibility, (4) dependency
starvation, (5) a package boundary, (6) ergonomic inversion — the right path
becomes the lazy one.

As originally written this gate was rung 2. `@owner` lifts Scan A toward rung 6.
celilo#847's D9 is a worked example of rung 3 and it holds.

The barrier worth building next is rung 5, and celilo **already has it — pointing
one way only.** A module physically cannot import core: `modules/*/scripts` is
outside the workspace globs and depends solely on `@celilo/capabilities`. That
rule is never violated, and no test enforces it. The reverse direction has a
paragraph of prose and 48 open violations. Splitting `@celilo/capabilities` into a
zero-runtime contract package plus separate core-only and module-only halves would
give `generateCaddyfile` (X8) nowhere to live except caddy — by resolution
failure, not policy. Two facts say that seam already exists unmarked: 11 of the
package's files are pure type with no runtime, and `public-web.ts` is the only
file in it importing a node builtin.

---

## 6. What this audit did not cover

- Ansible generation beyond `templates/generator.ts`'s DNS-ingress path.
- `packages/mcp*`, `packages/registry-server`, `packages/visualizer`.
- Drizzle migration files (they follow the schema; migrating T1/T2/T3/T6 will
  need its own plan).

Previously excluded, **now folded in** (the agents holding them have finished):

- `modules/wireguard-manager/` and `modules/caddy-internal/` — swept. They hold no
  core violations themselves, but sweeping them surfaced **X11** below, which the
  original pass missed because the exclusion also hid core's references to them.
- celilo#847's consumer-cleanup hook — shipped. S1 is closed by it; S2 still
  stands.

---

## 7. Appendix — the 37 `@owner` rulings

Scan A's tags, ruled for every table in `schema.ts`, not just the 9 this audit
examined. Line numbers are the `export const` line against `origin/main`
@ `9981a682`.

Derived twice, independently: once here, once by `celilo/module-barrier-gate`
reading the docblocks cold before seeing section 1. **Both passes produced the
same four capability-owned tables.** That agreement is the reason this appendix is
worth trusting enough to write into the schema.

**`@owner capability:*` — 4**

| line | table | tag |
|---|---|---|
| :542 | `web_routes` | `@owner capability:public_web` |
| :580 | `port_forwards` | `@owner capability:firewall` |
| :636 | `trusted_sources` | `@owner capability:firewall` |
| :779 | `dns_internal_records` | `@owner capability:dns_internal` |

**`@owner celilo` — 33**, with the reason to write beside each:

| line | table | reason |
|---|---|---|
| :64 | `modules` | the module registry itself |
| :116 | `module_configs` | generic per-module KV; the migration destination (T9) |
| :138 | `capabilities` | the brokering table — who provides what (T8) |
| :158 | `capability_secrets` | custody of ciphertext keyed by capability id; holds no format knowledge |
| :182 | `secrets` | same, keyed by module |
| :200 | `system_config` | generic operator KV |
| :214 | `system_secrets` | same, encrypted |
| :229 | `module_integrity` | package checksums + signature — tamper detection |
| :246 | `ip_allocations` | IPAM is a core primitive |
| :262 | `ip_reservations` | same |
| :276 | `vmid_reservations` | same — infra-provider columns, out of scope per S17 |
| :290 | `module_builds` | build metadata per module version |
| :385 | `container_services` | infra-provider registry — out of scope per S17 |
| :409 | `machines` | the machine pool |
| :454 | `module_infrastructure` | which infra hosts which module — infra-provider columns, S17 |
| :495 | `module_systems` | deployment state per addressed host — infra-provider columns, S17 |
| :682 | `dns_registrations` | claim ledger, deliberately stores no address (T4) |
| :725 | `dns_registration_consumers` | the consumer SET — dies with the last consumer (T5) |
| :759 | `public_dns_evidence` | the audit subsystem's state about its own ability to observe (T7) |
| :820 | `backup_storages` | backup destinations — infra-provider columns, S17 |
| :844 | `backups` | backup metadata |
| :891 | `module_operations` | in-flight operation tracking |
| :922 | `aspect_approvals` | operator consent, per module version + scope hash |
| :965 | `api_principals` | remote-API identity + grants |
| :1012 | `people` | "deliberately independent of any transport or module" (its own docblock) |
| :1033 | `routes` | who celilo pages and how — the calibration example in section 5 |
| :1068 | `escalation_policies` | named escalation policy |
| :1083 | `escalation_steps` | ordered steps of one |
| :1109 | `monitors` | what runs, how often, how failures route |
| :1143 | `monitor_runs` | did the run execute at all |
| :1159 | `suppression_windows` | time-boxed deliberate suppression |
| :1178 | `alerts` | the alert lifecycle |
| :1269 | `notification_deliveries` | one outbound message + its reply token |

The five tables carrying `out of scope per S17` are the infra-provider case
discussed under Scan A: core-owned, but the reason belongs beside the table rather
than only here.
