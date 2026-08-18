# Enforce the module-business barrier in celilo core

## Why

celilo orchestrates modules; it should not know what they do. Today it does — it
stores providers' domain objects in its own schema, runs services named after
their capabilities, and branches on capability names in the loader. The audit in
[inventory.md](./inventory.md) found 49 such rows.

This is not cosmetic. `private_web` was designed to write routes into celilo's
`web_routes` table, and private routes were picked up and served by the *public*
caddy (celilo#840). The leak was downstream of celilo owning a table of HTTP proxy
configuration at all.

The gap is already visible in the specs. `public-web-provider-reconcile` states
that the capability "holds zero provider-specific code"; in fact
`capability-loader.ts` reads caddy's hostname config and derives the registrar's
domains through namecheap's secret-key shape, and
`packages/capabilities/src/public-web.ts` renders caddy's complete Caddyfile in
1072 lines shipped to every module. The spec describes the intent. This change
makes the code match it, and adds a gate so it stays matched.

Why now: each individual addition looks reasonable, so this regrows continuously.
Without a gate the audit is a snapshot that is stale the week after it lands.

## Relationship to celilo#847 (SHIPPED — re-validated 2026-08-18)

celilo#847 shipped in both halves (`baf2c70d` contract+dispatch, `1b752ab5` the
module half). Two audit rows are settled by it and are **not** claimed here:

- **S1 `web-route-cleanup.ts`** — deleted. `services/consumer-cleanup.ts` replaces
  it and contains no capability names. Closed.
- **Hook-name list drift (celilo#821)** — its **D9** consolidated four
  hand-maintained lists into one `HOOK_NAMES`, enforced by
  `satisfies Record<HookName, …>`. A rung-3 type-level barrier, and it works.

D9 also **settles part of inventory row X2 against this audit's recommendation.**
X2 argued hook names should stop being a closed list so a provider could declare a
capability hook without a core release; D9 keeps the list closed deliberately,
because closed is exactly what lets the type-checker be the gate. Both are
coherent and they cannot both hold. **X2 is not claimed here** — an approved,
shipped design is a contract. It is recorded as an open question, with the
evidence that the question is live: shipping `on_consumer_removed` still required
editing core's closed list.

**The sequencing constraint is released.** #847 is on `main`, so nothing here is
blocked on another agent.

## What Changes

**Phase 1 — the gate, and the debt made visible.** A recurrence-gate test
following the existing `policy/no-hand-built-ssh.test.ts` precedent: three scans
(new `sqliteTable` names; every name in `KNOWN_CAPABILITY_NAMES` grepped across
`apps/celilo/src` and `packages/capabilities/src`; new service filenames carrying
a capability name) against a checked-in baseline seeded with all 49 rows. The
baseline may shrink freely and may only grow with a justification a reviewer sees.
No behavior change. Independent of everything else.

**Phase 2 — the hardcoded capability registry.** `capabilities/well-known.ts`
stops holding canonical hostnames, required zones, and data schemas carrying
literal ports (`443`, `53`, and `9000`, which is authentik's). The provider module
declares them; core enforces what is declared. `services/zone-policy.ts`'s
duplicate `ZONE_REQUIREMENTS` table is deleted rather than kept in sync — two
hand-maintained copies of one policy is the same defect celilo#821 records for
hook names. Independent of #847.

**Phase 3 — fold the loader's capability-name branches.** The **seven**
`capName === '...'` branches, the ~200-line `public_web` framework block, the
injected firewall stores, and `CAPABILITY_MODULE_MAP` become provider declarations
rather than things core knows. **BREAKING** for provider modules.

> Note: #847's **D10** reads `CAPABILITY_MODULE_MAP` to decide which providers get
> the cleanup hook, so replacing that map must keep an equivalent answer available.
> The map has since grown 11 → 13 entries.

**Phase 4 — migrate the provider-domain tables.** `web_routes`, `port_forwards`,
`trusted_sources`, `dns_internal_records` move to `module_configs` under a key of
the provider's own, following the `wireguard-manager` D2 precedent. The *claim*
half of each row (`module_id`, `registered_by`) stays in core — that is the
cross-module attribution celilo legitimately owns, and dropping it is the mistake
that made `dns_registration_consumers` necessary (celilo#626 / design D5).
`dns_registrations`, `dns_registration_consumers`, `public_dns_evidence` and the
`capabilities` table stay in core; they are bookkeeping, not domain.

> #847 has already rewritten ownership semantics for these exact tables (its
> **D5**: "ownership is a SET, and a registration declares that set entire"). The
> migration must preserve that set model rather than reintroduce a single
> `consumer_module_id` — the celilo#626 mistake.

**Phase 5 — provider product out of core and out of the shared package.** The
Caddyfile generator (1072 lines) and firewall interface classification leave
`@celilo/capabilities` for their providers; the firewall audit and reach services
that shell `iptables-save` leave core; the three capability-named CLI verbs
(`celilo dns`, `celilo firewall`, `celilo token`) are reshaped. **BREAKING** for
the CLI surface and the `@celilo/capabilities` public API.

Explicitly kept in core, with the reason recorded: `dns_registrations` and its
consumer set, `public_dns_evidence`, `public-dns-probe.ts` (deliberately off-fleet
— it refuses the fleet's own resolver), `ensureDnsIngressIp` (already
declaration-driven and the model for the rest), and the contract-only files in
`@celilo/capabilities`.

## Capabilities

### New Capabilities
- `module-business-barrier`: the normative rule separating cross-module
  bookkeeping (celilo's) from provider domain (the module's), the test that
  decides which side a given table/service/branch falls on, and the recurrence
  gate that enforces it. This is the spec the audit's 49 rows were ruled against.

### Modified Capabilities
- `well-known-capabilities`: today core SHALL maintain a registry declaring each
  well-known capability's `canonical_hostname`, `required_zone` and
  `zone_enforced`. That registry names implementations and is duplicated in
  `zone-policy.ts`. The requirement changes to: the *provider module* declares
  these in its manifest, and core enforces what is declared rather than holding
  its own table.
- `public-web-provider-reconcile`: the spec already says the capability holds zero
  provider-specific code. The requirement gains the route store's location
  (provider-owned, not a core table) and the ownership split that survives it.
- `firewall-capability`: the port-forward and trusted-source desired-state stores
  move to the provider; the requirement records where they live and what core
  retains for attribution.
- `internal-dns-reconcile`: `dns_internal_records` moves to the provider; the
  doctor's natIp assertion asks the provider rather than reading a core table.

`hook-authoring-api` is deliberately **not** listed — celilo#847's D9 owns it.

## Impact

**Core (`apps/celilo/src`)** — `db/schema.ts` (4 tables),
`hooks/capability-loader.ts` (1200 lines, the largest single file),
`capabilities/well-known.ts`, `services/zone-policy.ts`, `variables/context.ts`,
10 services under `services/` and `services/audit/`, 3 CLI command trees.

**Shared package (`packages/capabilities`)** — `public-web.ts` (1072 lines) and
`interface-classification.ts` move to their providers. **BREAKING**: every module
bundles this package (celilo#173 — modules run their bundled copy), so each
consumer republishes and redeploys.

**Modules** — `caddy` (route storage, Caddyfile generation), `namecheap`,
`technitium` and `knot-unbound-internal` (internal records),
`iptables`/`greenwave` (port forwards, trusted sources, interface
classification), `authentik` (idp CLI surface), `forgejo` (reads `web_routes`).

**Data** — four table migrations with live fleet state behind them. celilo is
Phase 0 (destructive migrations acceptable), but celilo-mgr holds real fleet state
and each migration needs a backup/restore path proven before it runs.

**Out of scope** — `modules/wireguard-manager/` and `modules/caddy-internal/`
(another agent is active there), ansible generation beyond the DNS-ingress path,
`packages/mcp*`, `packages/registry-server`, `packages/visualizer`, and everything
celilo#847 owns.
