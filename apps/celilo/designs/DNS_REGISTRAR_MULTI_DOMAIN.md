# Multi-Domain DDNS for `dns_registrar`

## Context

The `dns_registrar` capability today is implicitly single-zone:

```ts
interface RegisterHostRequest {
  host: string;  // leftmost label, e.g. "www" or "@"
  ip: string;
}
```

The zone is hardcoded to the registrar module's `primary_domain` config
field. This was fine when caddy served exactly one domain (the
primary), but it doesn't survive any setup where caddy fronts FQDNs
across multiple zones.

Concrete failure (observed during prod deploy of `celilo-website`,
2026-04-26):

- User has Namecheap configured with `primary_domain: example.net`
  and `additional_domains: ["celilo.computer"]`. The DDNS interview
  we shipped in `18797b8` already collected a separate DDNS password
  for `celilo.computer` into `additional_ddns_passwords`.
- caddy is configured with `hostnames: ["example.net", "celilo.computer"]`
  via the cross-module ensure interview from `5c5e9d0`.
- caddy's `setup-network.ts` (on_install) runs `registerHost(www, ip)`
  and `registerHost(@, ip)` — both target `example.net` because
  that's the registrar's `primary_domain`.
- `celilo.computer`'s public DNS A records stay at the Namecheap
  parking IPs (`1.99.99.99`, `1.1.88.88`) forever. Let's Encrypt
  validates against the Namecheap parking page, gets a Namecheap
  ad-block-key HTML response, fails the challenge:

  ```
  Invalid response from http://www.celilo.computer/.well-known/acme-challenge/...:
    "<!DOCTYPE html><html lang=\"en\" data-adblockkey=..."
  ```

- Caddy never gets a cert for celilo.computer; deploy of
  celilo-website fails its health-check.

The framework knows the user owns multiple zones. The framework
collected per-zone DDNS passwords. The framework just isn't *using*
them — `registerHost` has no way to address a zone other than the
primary.

This also explains why the website-deploy e2e test passes despite
the bug: that test puts everything (caddy, celilo-website,
namecheap.primary_domain) on a single domain. It never exercises the
multi-domain path. The deeper problem here isn't just one missing
test — it's that we have no systematic way to ensure capabilities
that admit "more than one of X" are actually exercised with N>1 in
the e2e suite. See **Testing Gaps** below for a broader fix.

## User's Vision

> Multi-domain setups must work end-to-end with no manual DNS
> editing. Caddy serves whatever FQDNs the user configures; the
> framework updates DDNS records for every one of them, on whatever
> zone they belong to, using the credential the user already supplied
> for that zone. The product can't be "set up DDNS, then also go
> manually edit A records in your Namecheap dashboard." That's the
> opposite of what we're building.

## Design Decisions

### 1. `registerHost` takes an FQDN, not a `(host, domain)` pair

```ts
interface RegisterHostRequest {
  /**
   * Fully-qualified domain name to point at `ip`. The capability
   * resolves the parent domain by longest-suffix match against its
   * `domains`; everything to the left is the host label.
   * Examples (with domains = ["example.net", "celilo.computer"]):
   *   "www.example.net"     → domain=example.net,    host=www
   *   "example.net"         → domain=example.net,    host=@
   *   "celilo.computer"       → domain=celilo.computer,  host=@
   *   "static.celilo.computer"→ domain=celilo.computer,  host=static
   */
  fqdn: string;
  ip: string;
}
```

Callers stop guessing which domain is in play; they always pass the
full name they want resolved. The capability implementation owns the
mechanical details (domain match, password lookup, API quirks).

The old `host` field is dropped — there's no clean migration path
that preserves both shapes without reintroducing the implicit-primary
ambiguity. We bump `dns_registrar` to 4.0.0 (breaking) and update
every consumer.

### 2. Domain resolution = longest-suffix match against the registrar's `domains`

The capability's `domains` data field lists every domain the
registrar can update. For an incoming FQDN, the capability finds the
longest entry that matches the FQDN as a suffix:

```ts
function resolveDomain(fqdn: string, domains: string[]): string | null {
  let best: string | null = null;
  for (const domain of domains) {
    if (fqdn === domain || fqdn.endsWith(`.${domain}`)) {
      if (best === null || domain.length > best.length) best = domain;
    }
  }
  return best;
}
```

This generalizes the matcher we already use in `isHostnameInAnyZone`
(public-web.ts) — that helper becomes a thin wrapper that calls
`resolveDomain` and checks the result is non-null. We rename the
helper itself to `isHostnameInAnyDomain` for terminology consistency.

If no domain matches, `registerHost` throws `MissingProviderInputError`
targeting the registrar's `managed_domain` ensure block (the same
flow we shipped in `18797b8`). The framework prompts the user to add
the new domain; the registrar redeploys; `registerHost` retries.

> **Terminology note.** Earlier drafts used the word "zone" (DNS-server
> jargon for "the apex of an authoritative delegation"). Celilo
> already uses "zone" to mean a security region (`internal`, `dmz`,
> `app`, `secure`, `external`); two meanings of the same word in the
> same codebase invites bugs. Throughout this design and in the code
> that lands from it, "domain" refers to the DDNS concept and "zone"
> stays reserved for security regions only.

### 3. Password lookup per domain

Each domain has its own DDNS password. With the unified schema (see
Decision 4 below), passwords live in a single `ddns_passwords` map
keyed by domain — no primary-vs-additional split.

```ts
function passwordForDomain(
  domain: string,
  passwords: Record<string, string>,
): string | null {
  return passwords[domain] ?? null;
}
```

If the password is missing for a domain, the capability throws a
structured error pointing at the registrar's existing
`managed_domain` ensure block — the framework runs the ensure
interview to collect the missing password.

### 4. Collapse storage to a single `domains` array (no primary-vs-additional split)

Today the namecheap module stores three closely-related fields:

- `primary_domain` (string, required) — one specific domain
- `additional_domains` (array, optional) — other domains
- (capability data) `managed_domains` — derived as `[primary_domain, ...additional_domains]`

The split is a footgun. There's nothing semantically special about
the "primary" — it's just "the first one the user typed". The
multiple shapes drift relative to each other: `primary_domain` and
`additional_domains` can be edited independently, but `managed_domains`
is downstream and assumes both are coherent. And it pushes
"pluck-the-first-one" logic onto every consumer.

Replace with a single canonical field:

```yaml
variables:
  owns:
    - name: domains
      type: array
      required: true
      description: |
        Every domain this Namecheap account manages. The first entry
        is the canonical default (used by consumers that need a
        single domain, e.g. for ACME contact info or default
        registrations). Add more via `celilo module config set` or
        the cross-module ensure interview.
      source: user
```

And a single secret keyed by domain (no primary-special-case):

```yaml
secrets:
  declares:
    - name: ddns_passwords
      type: string
      required: true
      description: |
        JSON object mapping each managed domain to its Namecheap
        Dynamic DNS password (from Advanced DNS → Dynamic DNS panel).
        Example: {"example.net":"abc...","celilo.computer":"def..."}
      sensitive: true
```

The ensure block becomes correspondingly cleaner:

```yaml
ensures:
  - id: managed_domain
    description: Add a domain to the set this Namecheap account manages.
    inputs:
      - kind: append_to_array
        target: config.domains
      - kind: set_in_object
        target: secret.ddns_passwords
        key: "{{value}}"
        prompt: "Namecheap DDNS password for {{value}}"
        hint: "From Namecheap → Domain → Advanced DNS → Dynamic DNS panel"
    post: redeploy_self
```

Same shape as before, just collapsed into `domains` /
`ddns_passwords` instead of primary-plus-additionals.

### 5. Capability data block exposes a *computed* `primary_domain`

Consumers shouldn't reach into `domains[0]` themselves — that's
exactly the kind of low-level operation the framework should
centralize. The data block declares `primary_domain` as an alias
that the framework resolves at read time:

```yaml
provides:
  capabilities:
    - name: dns_registrar
      version: 4.0.0
      data:
        provider: namecheap
        domains: $self:domains
        primary_domain: $self:domains[0]   # computed alias
      ensures:
        - id: managed_domain
          ...
```

A consumer that legitimately wants "the user's canonical domain"
references `$capability:dns_registrar.primary_domain` and gets
`domains[0]` resolved for them. They never see the indexing.

This requires a small additive extension to the celilo template
engine: support `[N]` array-indexing on `$self:` references in the
capability data block. Today the engine resolves `$self:NAME` to a
flat value lookup; `$self:NAME[N]` extends that to "look up `NAME`,
then take element `N`". Out-of-bounds returns null and the resolver
flags the manifest as invalid at import time.

> **Syntax note.** The bracket form (`$self:domains[0]`) keeps
> celilo's existing `:` namespace prefix and adds bracket indexing,
> rather than switching to dot-traversal (`$self.domains[0]`) which
> would conflict with `$capability:NAME.PATH` where `.` already means
> "path segment". One symbol per concept.

This pattern generalizes cleanly to other modules later — anywhere
a list's first element is conventionally treated as a "default", the
manifest can declare a computed alias instead of pushing the index
onto consumers. We don't add any other indexing forms (`[0..N]`,
`[name="x"]`, etc.) — we keep the extension minimal and revisit if
a future module needs more.

### 6. Caddy iterates `caddy.hostnames` and calls `registerHost` for each

Replaces today's manual `host: hostname` / `host: '@'` pair:

```ts
// modules/caddy/scripts/setup-network.ts
for (const fqdn of caddyHostnames) {
  const result = await capabilities.dns_registrar.registerHost({
    fqdn,
    ip: publicIp,
  });
  if (!result.success) {
    throw new Error(`DDNS update failed for ${fqdn}: ${result.error}`);
  }
}
```

No more leftmost-label gymnastics. No more "register the apex too as
a separate call". Whatever's in `caddy.hostnames` is what gets DDNS
updated. The framework already validates that every entry in
`caddy.hostnames` is matched by some `domain` (suffix-match check
from `5c5e9d0`), so this loop never finds a hostname the registrar
can't address.

The implicit `@` registration that caddy does today is dropped — the
apex is just another entry in `caddy.hostnames` if the user wants
it. The cross-module ensure interview surfaces missing entries
automatically.

### 7. Bump `dns_registrar` to 4.0.0 (breaking)

`RegisterHostRequest`'s shape changes — old consumers don't compile
against the new interface. The data block also drops
`primary_domain` as a stored value (replaced by the computed
alias) and renames `managed_domains` to `domains`. `caddy` is the
only current caller of `registerHost`; both it and `authentik`
(which references `$capability:dns_registrar.primary_domain` in its
manifest) get updated in the same change. The capability ABI
registry refuses to load `dns_registrar@3.0.0` consumers after this
lands — that's intentional. There are no legacy consumers in the
wild.

### 8. E2E gap: add a multi-domain test

A new test (working name `website-deploy-cross-domain`) puts the
website on a *different* domain from the namecheap primary:

```ts
const NAMECHEAP_DOMAINS = ['iamtheinternet.org', 'celilo.computer'];
const SITE = 'celilo.computer';   // celilo-website.domain — different from domains[0]

await net.celilo(`module config set namecheap domains '${JSON.stringify(NAMECHEAP_DOMAINS)}'`);
await net.celilo(`module secret set namecheap ddns_passwords '${JSON.stringify({
  'iamtheinternet.org': 'test123',
  'celilo.computer': 'test456',
})}'`);
await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org","${SITE}"]'`);
// ...
```

This exercises the path that broke in production: caddy publishes a
hostname on a domain the registrar manages but isn't the canonical
default. After this design lands, this test stays green; before it,
it would have caught the bug.

## Migration Plan

Phase 0 + no production users beyond your own deploy = clean break.
No back-compat shim. Order of operations:

1. Land the template-engine `[N]` indexing extension (Phase 0
   below) — small, additive, unblocks the rest.
2. Land the capability + caddy + namecheap changes in one commit
   (Phases 1–3 below).
3. Bump consumer manifests: `caddy.requires.dns_registrar` to 4.0.0
   and any module referencing `$capability:dns_registrar.primary_domain`
   gets reviewed (the value still resolves under the alias, but the
   capability version constraint changes).
4. Run e2e tests including the new multi-domain one.
5. Re-deploy in your own setup; the cross-module ensure interview
   should now fully cover celilo.computer's DDNS too.

## Implementation Plan

### Phase 0 — Template engine: `[N]` indexing on `$self:`

Files:

- `apps/celilo/src/variables/` (the resolver) — extend the parser
  for `$self:NAME` references to accept an optional trailing `[N]`
  where N is a non-negative integer literal. When present, look up
  the variable, ensure it's an array, and return element N.
  Out-of-bounds → resolver error at import time. Type mismatch
  (variable isn't an array) → resolver error.
- `apps/celilo/src/manifest/schema.ts` — no change. The data block
  values stay `unknown`; the resolver does the work.

Acceptance: unit tests covering `$self:domains[0]`, `$self:domains[1]`,
out-of-bounds, non-array variable, missing variable. The bracket
form is rejected on non-`$self:` namespaces (we don't add it to
`$capability:`/`$system:`/`$secret:` in this pass — keep the change
narrow).

### Phase 1 — Capability shape

Files:

- `packages/capabilities/src/dns-registrar.ts`
  - `RegisterHostRequest` shape change (`host`+implicit-domain →
    `fqdn`).
- `packages/capabilities/src/utils.ts`
  - Add `resolveDomain(fqdn, domains): string | null` — longest-suffix
    match against the registrar's domains. Pure function.
- `packages/capabilities/src/public-web.ts`
  - Rename `isHostnameInAnyZone` → `isHostnameInAnyDomain`. Re-implement
    as `resolveDomain(fqdn, domains) !== null`.
  - Update every internal use + the export in `index.ts`.
- `apps/celilo/src/manifest/schema.ts` — no change.

Acceptance: tests for `resolveDomain` (apex match, sub match,
non-match, longest-suffix preference when domains overlap, e.g.
`["example.com", "sub.example.com"]` and FQDN `foo.sub.example.com`
should match `sub.example.com`). Existing `isHostnameInAnyDomain`
tests still pass under the new name.

### Phase 2 — Namecheap manifest + register-host

Files:

- `modules/namecheap/manifest.yml`
  - Drop `primary_domain` and `additional_domains` variables.
  - Add single `domains` variable (array, required).
  - Drop `ddns_password` and `additional_ddns_passwords` secrets.
  - Add single `ddns_passwords` secret (JSON object).
  - Bump capability version to 4.0.0.
  - Data block: `domains: $self:domains`,
    `primary_domain: $self:domains[0]` (computed).
  - Update `ensures: managed_domain` block to use
    `config.domains` and `secret.ddns_passwords`.
- `modules/namecheap/scripts/register-host.ts`
  - Accept `fqdn` instead of `host`. Resolve domain via the shared
    `resolveDomain` helper. Look up password in `ddns_passwords[domain]`.
    Throw `MissingProviderInputError(namecheap, "managed_domain", fqdn)`
    when the domain isn't in the list, or
    `MissingProviderInputError(namecheap, "managed_domain", domain)`
    when password is missing.
  - Update `createNamecheapRegistrar` factory + `defineCapabilityFunction`
    wiring.
- `modules/namecheap/scripts/register-host.test.ts` — covers:
  - FQDN matching domains[0] → host=`@`, uses passwords[domains[0]].
  - FQDN matching domains[1] (sub-domain of) → host=label,
    uses passwords[domains[1]].
  - FQDN matching no domain → throws `MissingProviderInputError`
    with the FQDN as `value` (user adds the domain).
  - Domain in list but missing password → throws
    `MissingProviderInputError` with the domain as `value`.
  - Apex FQDN (= domain exactly) → host=`@`.

### Phase 3 — Caddy + other consumers

Files:

- `modules/caddy/scripts/setup-network.ts`
  - Replace the two existing `registerHost` calls with a loop over
    `caddy.hostnames` calling `registerHost({fqdn, ip})` for each.
  - Drop the implicit `@` registration — the apex is now just
    another entry in `hostnames` if the user wants it.
- `modules/caddy/manifest.yml`
  - Bump `requires.dns_registrar` to 4.0.0.
- `modules/authentik/scripts/setup-admin.ts`
  - Update its `registerHost` call site to the new `fqdn` shape
    (it constructs an FQDN via `subdomainOf` already, so the
    change is the parameter name + drop manual host/domain split).
- `modules/authentik/manifest.yml`
  - Bump `requires.dns_registrar` to 4.0.0.

### Phase 4 — E2E coverage

Files:

- `modules/celilo-website/e2e/website-deploy-cross-domain.test.ts`
  (new). Mirrors `website-deploy.test.ts` but uses two distinct
  domains for namecheap.domains[0] vs the website's `domain`.
- `packages/e2e/config/dns/celilo.computer.zone` (new) — static
  zone served by the e2e namecheap-dns simulator. Apex and `www`
  point at the firewall's public IP, exactly as we'd see post-DDNS
  in real life.
- `packages/e2e/docker-compose.shared.yml` — mount the new zone
  file into namecheap-dns.
- `packages/e2e/config/dns/knot-namecheap.conf` — add the new zone
  declaration.

## Testing Strategy

### Unit

- `packages/capabilities/src/utils.test.ts` — extend with
  `resolveDomain` cases (apex match, sub-match, non-match,
  longest-suffix preference when domains overlap).
- `apps/celilo/src/variables/...test.ts` — `[N]` indexing on
  `$self:` refs (in/out of bounds, non-array, etc. — see Phase 0
  acceptance).
- `modules/namecheap/scripts/register-host.test.ts` — see Phase 2.
- `modules/caddy/scripts/setup-network.test.ts` — extend mocks to
  assert the loop runs once per hostname with the right FQDN.

### Integration (`apps/celilo/test-integration/`)

- New test exercising cross-module ensure → multi-domain DDNS:
  1. Import namecheap, caddy, celilo-website.
  2. Set `caddy.hostnames = ["www.example.com", "celilo.computer"]`,
     `namecheap.domains = ["example.com"]`.
  3. Drive `module deploy celilo-website` with stub interview that
     supplies the additional DDNS password.
  4. Assert: `registerHost` was called with `fqdn=www.example.com`
     using primary password and `fqdn=celilo.computer` using the
     additional password.

### E2E

- `website-deploy-cross-domain` (Phase 4 above). Ask user before
  running per project policy. This is the regression guard for the
  bug that triggered this design.

## Testing Gaps (the broader fix)

The single missing test is symptomatic. The deeper issue: we have no
systematic discipline for ensuring capabilities that admit "more than
one of X" are actually exercised with N>1 in e2e. Anywhere the API
shape is `array` or `map`, a test that only ever uses N=1 will pass
even when the multi-element path is broken.

**Audit checklist** (runs once now, then whenever a new capability
or module lands):

For every capability and every module manifest, identify each field
whose type is `array`, `object`, or `map`. For each one, ask:

1. Does at least one e2e test exercise this field with N>1 distinct
   values?
2. Are those values *meaningfully different* (different domains,
   different zones, different ports — not just "two of the same kind
   of thing")?
3. Does the test assert behavior that would be wrong if only the
   first element worked?

Answers go in a top-level table in `packages/e2e/COVERAGE.md` (new
file). Anywhere all three answers aren't "yes", that's a gap to
either close (write the test) or document why it's intentionally
deferred.

**Initial entries the audit will find:**

| Field | Coverage | Action |
|---|---|---|
| `namecheap.domains` (was `additional_domains`) | N=1 only | Phase 4 of this design fixes |
| `caddy.hostnames` | N=2 in `website-deploy` (same domain) | Add cross-domain variant |
| `iptables.exposed_services` | unclear | Audit + fill |
| `public_web` registrations across modules | partial (auth + website on same domain) | Add cross-domain variant |
| every `secret: object` field | typically only one key tested | Add tests as the modules using them grow |

**New-module checklist** (added to `MODULE_DEVELOPMENT_GUIDE.md` as
part of Phase 4): when authoring a module, list every field whose
type permits multiple values; for each, write at least one e2e or
integration test that uses N≥2.

## Critical Files

**New:**
- `apps/celilo/designs/DNS_REGISTRAR_MULTI_DOMAIN.md` (this doc).
- `modules/celilo-website/e2e/website-deploy-cross-domain.test.ts`.
- `packages/e2e/config/dns/celilo.computer.zone`.
- `packages/e2e/COVERAGE.md` (Testing Gaps table).

**Modified:**
- `apps/celilo/src/variables/...` — Phase 0 `[N]` indexing.
- `packages/capabilities/src/dns-registrar.ts`
- `packages/capabilities/src/utils.ts` + `utils.test.ts`
- `packages/capabilities/src/public-web.ts` (rename
  `isHostnameInAnyZone` → `isHostnameInAnyDomain`).
- `modules/namecheap/manifest.yml`
- `modules/namecheap/scripts/register-host.ts` + test
- `modules/caddy/manifest.yml`
- `modules/caddy/scripts/setup-network.ts` + test
- `modules/authentik/manifest.yml` + scripts/setup-admin.ts
- `packages/e2e/docker-compose.shared.yml`
- `packages/e2e/config/dns/knot-namecheap.conf`
- `reference/MODULE_DEVELOPMENT_GUIDE.md` (new-module N≥2 checklist).

**Reference (read but don't change):**
- `apps/celilo/designs/CROSS_MODULE_CONFIG_INTERVIEW.md` — the
  ensure mechanism this design leans on for missing-password and
  missing-domain error paths.
- `apps/celilo/designs/CADDY_HOSTNAME_LIST.md` — the `caddy.hostnames`
  shape this design consumes.

## Decisions Confirmed in Review

1. **Singular `registerHost`.** No batched `registerHosts`. Namecheap's
   DDNS API is per-host anyway; batching saves nothing. Revisit if a
   future registrar benefits.

2. **No back-compat shim.** Hard 4.0.0 cut. The semantics of `host`
   (label) and `fqdn` (full name) differ; conflating them is exactly
   the ambiguity that produced the bug.

3. **Drop caddy's implicit apex registration.** The configured
   `caddy.hostnames` list is the sole source of truth. The
   cross-module ensure flow surfaces missing entries automatically.
   Users who want the apex add it explicitly.

4. **No separate `default_zone` data field.** Folded into the
   computed `primary_domain` alias (Decision 5 above). One concept,
   one name.

