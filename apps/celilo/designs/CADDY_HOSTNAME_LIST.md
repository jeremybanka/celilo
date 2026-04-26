# Caddy Hostname List: Make Hosts First-Class

## Context

Today the `public_web` capability has a two-tier model for which hostname a
route lives on:

- **Implicit primary**: routes that set neither `subdomain` nor `customDomain`
  fall into a default bucket that silently lives under
  `{caddy.hostname}.{caddy.primary_domain}` (e.g. `www.iamtheinternet.org`).
  The caddy manifest derives `primary_domain` from
  `$capability:dns_registrar.primary_domain` — there's exactly one, hardcoded
  by the chain of derivations.
- **Bolt-ons**: routes can specify `subdomain: "auth"` (resolves to
  `auth.{primary_domain}`) or `customDomain: "celilo.computer"` (own FQDN
  outside the primary). Each gets its own Caddy site block.

Symptoms of this asymmetry:

1. **Path conflicts cross hosts.** Until the cross-module-interview commit
   (`18797b8`), the path uniqueness check in `register_route` was a flat
   `path === path` comparison, ignoring host. authentik's `auth/` collided
   with celilo-website's `celilo.computer/` even though they live in
   completely separate site blocks. That commit patched the check to be
   host-aware — but the fix still inherits the implicit-primary mental model.
2. **The "default" host is invisible.** A reader of caddy's manifest can't
   tell from the manifest alone that `www.iamtheinternet.org` is one of the
   hosts caddy serves; that's an emergent property of three derivations.
3. **`subdomain` is a leaky abstraction.** It assumes one parent domain
   (`primary_domain`). Want auth on a different base? You'd need a second
   `subdomain` field, or `customDomain`, or… today there's no clean answer.
4. **No place to declare additional canonical hosts.** Want to serve both
   `www.iamtheinternet.org` and `iamtheinternet.org` (apex)? You'd need
   a customDomain registration from another module, or a hard-coded duplicate
   in the Caddyfile generator.
5. **DNS validation is partial.** `register_route` checks customDomains
   against `dns_registrar.managed_domains`, but the implicit primary and
   subdomains aren't checked the same way — they're presumed to work because
   "the primary always works." That assumption breaks the moment a user
   migrates to a different registrar or has a misconfiguration.

## User's Vision

> Caddy should be set up from the beginning to know what hostnames it's
> using, even if it's `primary_domain`.

A flat, explicit model:

- Caddy serves a list of FQDNs. The first is the canonical default; the
  rest are equal peers.
- Every route is attached to one of those hostnames. There is no "default
  bucket" — routes that don't pick a hostname pick the first one *by name*.
- Routes registered for a hostname Caddy doesn't yet serve trigger the
  cross-module ensure interview (the mechanism we just shipped) against
  caddy: "celilo-website wants `celilo.computer` — add it to caddy's
  hostnames? (Y/n)".
- Caddyfile generation iterates the hostname list uniformly: one site
  block per hostname, no special-casing the primary.
- Validation is uniform: every hostname in caddy's list must be in some
  dns_registrar's `managed_domains`. No more silent assumption that the
  "primary" works.

## Design Decisions

### 1. Caddy manifest declares an explicit hostnames list

Replace the implicit-primary model with an explicit list:

```yaml
# modules/caddy/manifest.yml
variables:
  owns:
    - name: hostnames
      type: array
      required: true
      description: |
        FQDNs this Caddy instance serves. The first entry is the
        canonical default — routes that don't pick a hostname attach
        to it. Each FQDN must be in some dns_registrar's
        managed_domains.
      source: user
```

The `primary_domain` variable is dropped. So is the `hostname` variable that
prefixes it. Generation is fed the list directly.

The `public_web` capability data exports the list so consumers can read it:

```yaml
provides:
  capabilities:
    - name: public_web
      version: 3.0.0
      data:
        hostnames: $self:hostnames
        default_hostname: $self:hostnames[0]   # convenience for $capability: refs
        zone: dmz
        https_port: 443
        http_port: 80
```

Consumers that need to construct an FQDN read `$capability:public_web.default_hostname`
(or pick from `hostnames`), instead of inferring from a separate
`primary_domain`.

### 2. `register_route` takes `hostname` (FQDN), drops `subdomain`/`customDomain`

```ts
interface RegisterRouteRequest {
  type: 'static' | 'reverse_proxy';
  path: string;
  /** Optional. Defaults to caddy's first configured hostname. Must be an
   *  FQDN that caddy serves — see the cross-module ensure flow below. */
  hostname?: string;
  targetHost?: string;
  targetPort?: number;
  websocket?: boolean;
}
```

The two sub-fields fold into one. To keep the convenience of "just
say `auth`, figure out the rest" without reintroducing a server-side
special case, `@celilo/capabilities` ships a small helper consumers
call before invoking `register_route`:

```ts
import { subdomainOf } from '@celilo/capabilities';

await capabilities.public_web.register_route({
  type: 'reverse_proxy',
  path: '/',
  hostname: subdomainOf(capabilities.public_web, 'auth'),
  // resolves to e.g. "auth.iamtheinternet.org" by reading
  // public_web.default_hostname's apex.
});
```

The helper is pure: it reads `publicWeb.default_hostname` (e.g.
`www.iamtheinternet.org`), strips the leading label, prepends the
caller's prefix, and returns the FQDN. No manifest schema changes,
no special case in the capability — the API surface stays uniform.

### 3. Unknown hostnames trigger the cross-module ensure interview

This design *uses* the mechanism we just landed (`MissingProviderInputError`
+ `interviewForEnsureInputs`). When `register_route` is called with a
hostname not in caddy's list, it throws:

```ts
throw new MissingProviderInputError({
  providerModuleId: caddyModuleId,
  ensureId: 'managed_hostname',
  value: request.hostname,
  humanContext: `register_route hostname="${request.hostname}"`,
});
```

caddy's manifest declares the matching ensure:

```yaml
provides:
  capabilities:
    - name: public_web
      version: 3.0.0
      ensures:
        - id: managed_hostname
          description: Add a hostname to the set Caddy serves.
          inputs:
            - kind: append_to_array
              target: config.hostnames
          post: redeploy_self
```

Net effect: when celilo-website asks for `celilo.computer`, the framework
applies the change directly — no confirm prompt:

```
caddy doesn't yet serve "celilo.computer" — extending its config…
✓ caddy.hostnames ← appended "celilo.computer"
Redeploying caddy…
```

The reasoning: running `celilo module deploy <consumer>` is itself the
user's consent to whatever cross-module changes the consumer's hooks
imply. A confirm prompt right before the action is redundant — the
user would always say yes (they already typed the deploy command).
Prompts that gather *information* (e.g. namecheap's DDNS password)
still appear, because the framework genuinely doesn't know the value.

This means dropping the `Add it now? (Y/n)` confirm that ships in
`interviewForEnsureInputs` today (commit `18797b8`). Phase 1 of this
design removes it; the function still keeps `confirmOverride` /
`promptOverride` test seams. Tests that assert `declined: true` go
away.

…and the same retry then triggers the existing namecheap.managed_domain
ensure for the DNS side. Two ensures fire on first install of a new
hostname; idempotent on every subsequent deploy. (Loop guard already
present from `18797b8` — we lean on it.)

### 4. Caddyfile generation iterates hostnames uniformly

Replace the three-bucket split (main / subdomain / customDomain) with a
single per-hostname loop:

```ts
const routesByHostname = new Map<string, WebRoute[]>();
for (const route of routes) {
  const host = route.hostname ?? config.hostnames[0];
  const existing = routesByHostname.get(host) ?? [];
  existing.push(route);
  routesByHostname.set(host, existing);
}
for (const hostname of config.hostnames) {
  const hostRoutes = routesByHostname.get(hostname) ?? [];
  // emit `${hostname} { ... }` site block; default handler when empty
}
```

A single helper (`generateHostnameBlock`) emits one site block per FQDN.
The `# Default handler` and admin-API blocks are unchanged. The "main
domain" / "subdomain" / "custom domain" comments in the Caddyfile go
away — every block looks the same.

### 5. Schema migration for the routes table

The `web_routes` table currently has `subdomain` and `customDomain`
columns. The new model has just `hostname` (NOT NULL).

Phase 0 project policy + no production users = destructive migration:
drop the old columns, add `hostname` as NOT NULL, and let any pre-
existing test rows get cleared. No back-fill needed.

```sql
DROP TABLE IF EXISTS web_routes;
CREATE TABLE web_routes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  path TEXT NOT NULL,
  hostname TEXT NOT NULL,
  target_host TEXT,
  target_port INTEGER,
  websocket INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
```

`WebRoute` and the `RouteOps` shape lose `subdomain` and
`customDomain`, gain `hostname`. Modules redeploy to repopulate routes
on first deploy after the migration runs.

### 6. Path conflict check stays (now host-native)

`18797b8`'s `routeHostKey` helper goes away — the conflict check just
compares `(hostname, path)` directly. No bucket abstraction needed
once host is a first-class field.

```ts
const conflict = existingRoutes.find(
  (r) => r.path === request.path && r.hostname === requestHostname && r.moduleId !== moduleId,
);
```

### 7. dns_registrar managed_domains is enforced for *every* hostname

Before a hostname can be added to caddy's list (manifest or via ensure),
caddy validates each hostname against `dns_registrar.managed_domains`.
Hostnames that aren't managed throw the existing
`MissingProviderInputError(dns_registrar, "managed_domain", hostname)`,
which chains through to namecheap's interview flow.

This closes the silent-primary gap from Symptom 5: the primary now goes
through the same validation as customDomains do today.

### 8. Capability ABI bump: public_web 2.0.0 → 3.0.0

Breaking change to `register_route`'s parameter shape and to the
capability's `data` block. Bump major. Consumer manifests (currently
authentik, celilo-website) update their `requires.capabilities` entry
to 3.0.0 in the same change.

## Migration Plan

Phase 0 project policy lets us do a hard cut, no compat shim. Order of
operations:

1. Land schema migration + capability + Caddyfile generator + manifest
   schema in one commit.
2. Update authentik (`subdomain: 'auth'` → `hostname: 'auth.<...>`) and
   celilo-website (`customDomain` → `hostname`) in the same commit.
3. Bump caddy's manifest to 3.0.0 with the new `hostnames` array.
4. Run the full e2e suite to flush out anything that wasn't on the
   recompile path. (Ask user before running per project policy.)

No data preservation needed — the project has no production
deployments yet.

## Implementation Plan

### Phase 1 — Capability + manifest shape

Files:

- `packages/capabilities/src/public-web.ts`
  - `RegisterRouteRequest`: drop `subdomain`/`customDomain`, add `hostname`.
  - `WebRoute`: drop `subdomain`/`customDomain`, add `hostname`.
  - `PublicWebCredentials`: replace `managedDomains` with `hostnames`
    (the caddy-managed list) and `dnsManagedDomains` (registrar-managed).
  - `register_route`: validate hostname against `hostnames`; throw
    `MissingProviderInputError(caddyModuleId, "managed_hostname", ...)`
    when missing.
  - `generateCaddyfile`: replace the three-bucket loop with a single
    hostname loop. Drop `routeHostKey`.
- `apps/celilo/src/hooks/capability-loader.ts`
  - Read caddy's `hostnames` config; pass as `hostnames`.
  - Keep building `managedDomains` from dns_registrar; pass as
    `dnsManagedDomains`.
  - Pass `caddyModuleId` (the public_web provider's module id) for
    the structured-error throw.
- `modules/caddy/manifest.yml`
  - Drop `primary_domain` and `hostname` variables.
  - Add `hostnames: array` (required, source: user).
  - Bump capability version `public_web` → 3.0.0.
  - Add `ensures: managed_hostname` block.
- `apps/celilo/schemas/module-manifest.schema.json` regenerated.

Acceptance: schema validates; tests in `public-web.test.ts` cover the
new shape (route by hostname, conflict scoped by hostname, missing
hostname throws ensure error).

### Phase 2 — Schema migration + RouteOps

Files:

- `apps/celilo/src/db/schema.ts` — replace `subdomain`/`customDomain`
  with `hostname text NOT NULL`.
- New migration in `apps/celilo/migrations/`.
- `apps/celilo/src/services/web-routes.ts` (or wherever `RouteOps` is
  implemented) — drop the dropped fields, add `hostname`.

Acceptance: migration runs cleanly on a populated db; `RouteOps` tests
green.

### Phase 3 — Caddyfile generator rewrite

Files:

- `packages/capabilities/src/public-web.ts` — `generateCaddyfile`
  replaced. Tests in `public-web.test.ts` updated to match new layout
  (one block per hostname, longest-path-first within each block).

Acceptance: tests cover (a) two routes on same hostname, (b) routes
across N hostnames, (c) hostname with zero routes (default handler),
(d) cert / acme block emitted once.

### Phase 4 — Consumer migration

Files:

- `modules/authentik/scripts/setup-admin.ts` — `subdomain: 'auth'` →
  `hostname: <derived FQDN>`.
- `modules/celilo-website/scripts/publish.ts` — `customDomain` →
  `hostname`.
- `modules/authentik/manifest.yml` and `modules/celilo-website/manifest.yml`
  — bump `requires.public_web` to 3.0.0.

Acceptance: `bun test` in each module passes; manual deploy of one
small module against an isolated test instance reaches INSTALLED.

### Phase 5 — E2E

E2E suite covers caddy / website / dns-internal flows. Run the relevant
suites (ask user first per project policy). Tests likely need the same
`subdomain` → `hostname` migration as the consumers.

## Testing Strategy

### Unit

- `packages/capabilities/src/public-web.test.ts`:
  - `register_route` with known hostname succeeds.
  - `register_route` with unknown hostname throws
    `MissingProviderInputError` (provider = caddy, ensureId =
    `managed_hostname`).
  - Conflict only fires for `(hostname, path)` matches; same path on
    different hostnames coexists.
  - `generateCaddyfile` emits one block per hostname; longest-path-first
    within each block; default handler on a hostname with no routes.
- `apps/celilo/src/manifest/ensure-schema.test.ts`: extend to cover
  caddy's `managed_hostname` block (structurally identical to namecheap's
  `managed_domain`, so this is mostly defensive).

### Integration

- `apps/celilo/test-integration/` — new test:
  1. Import caddy with `hostnames: ['www.example.com']`.
  2. Import celilo-website with `hostname: 'celilo.computer'`.
  3. Drive `module deploy celilo-website` with a stub interview that
     accepts the prompts to extend caddy and namecheap.
  4. Assert: caddy.config.hostnames now contains both; namecheap was
     extended too; celilo-website deploy completes.

### E2E

`packages/e2e/tests/` — existing caddy-* and website-deploy tests need
migration to the new `hostname:` field. Run after consumer migration
lands. Ask user before running (project policy).

## Critical Files

**New:**
- `apps/celilo/designs/CADDY_HOSTNAME_LIST.md` (this doc).
- DB migration file under `apps/celilo/migrations/`.

**Modified:**
- `packages/capabilities/src/public-web.ts` (bulk of the change).
- `packages/capabilities/src/types.ts` (`WebRoute`).
- `apps/celilo/src/hooks/capability-loader.ts` (creds construction).
- `apps/celilo/src/db/schema.ts` (web_routes columns).
- `apps/celilo/src/services/web-routes.ts` (RouteOps impl).
- `modules/caddy/manifest.yml` (hostnames + ensures + capability version).
- `modules/authentik/manifest.yml` + `scripts/setup-admin.ts`.
- `modules/celilo-website/manifest.yml` + `scripts/publish.ts`.
- Test files alongside each.

**Reference (read but don't change):**
- `apps/celilo/designs/CROSS_MODULE_CONFIG_INTERVIEW.md` — the mechanism
  this design leans on.
- `apps/celilo/src/services/config-interview.ts` — `interviewForEnsureInputs`
  is what fires when an unknown hostname is requested.

## Decisions Confirmed in Review

1. **Subdomain convenience: helper in `@celilo/capabilities`.**
   `subdomainOf(publicWeb, 'auth')` (option C above). Keeps the
   capability API uniform (no server-side special case), no manifest
   schema changes, and authentik's migration is a one-line import +
   call. Already folded into Decision 2.

2. **Apex hostnames: explicit only.** Users who want both
   `iamtheinternet.org` and `www.iamtheinternet.org` list both in
   `hostnames`. No auto-inclusion. Surprising auto-inclusion is the
   kind of thing that bites later.

3. **Migration of pre-existing route rows: skip.** No production
   users yet, so the destructive migration in Decision 5 is fine —
   modules repopulate their routes on the first deploy after the
   schema change. No ordering hazard to manage.

4. **`hostnames` is user-required.** Don't try to auto-derive a
   default from `dns_registrar.primary_domain`. Multi-hostname setups
   need manual editing anyway and a wrong default is worse than a
   prompt. Revisit if the prompt feels noisy in practice.

5. **public_web 2.0.0 → 3.0.0 hard cut.** The capability ABI
   registry will refuse to load any module that still requires
   `public_web@2.0.0` — that's the intended behaviour. Consumer
   manifests (authentik, celilo-website) bump in lockstep.

6. **No confirm prompt on cross-module ensure.** Already covered in
   Decision 3, restated for the audit trail: deploying the consumer
   is consent for whatever cross-module config its hooks imply. The
   `Add it now? (Y/n)` prompt that ships in
   `interviewForEnsureInputs` (commit `18797b8`) gets removed in
   Phase 1.