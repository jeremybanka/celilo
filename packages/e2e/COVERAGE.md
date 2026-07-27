# E2E Test Coverage Audit

This document tracks how well the e2e suite exercises capability and module
fields whose type is `array`, `object`, or `map` — anywhere the framework's
public API admits "more than one of X."

## Why this exists

A test that only ever uses N=1 will pass even when the multi-element path is
broken. The bug fixed by `dns_registrar` 4.0.0 (see
`apps/celilo/designs/DNS_REGISTRAR_MULTI_DOMAIN.md`) escaped the existing e2e
suite for exactly this reason: the website-deploy-simple test put caddy, namecheap,
and the website all on a single domain, and the multi-domain code path was
never exercised.

## Audit checklist

For every capability and every module manifest, identify each field whose
type is `array`, `object`, or `map`. For each one, ask:

1. Does at least one e2e test exercise this field with **N > 1** distinct
   values?
2. Are those values **meaningfully different** (different domains, different
   zones, different ports — not just "two of the same kind of thing")?
3. Does the test assert behavior that would be **wrong if only the first
   element worked**?

Anywhere all three answers aren't "yes," that's a gap to either close (write
the test) or document why it's intentionally deferred.

## Coverage table

| Field | N>1? | Meaningfully different? | Asserts non-first works? | Status |
|---|---|---|---|---|
| `namecheap.domains` | yes (`website-deploy-cross-domain`) | yes (different TLDs: `iamtheinternet.org` + `example.net`) | yes (verifies example.net DNS+TLS while iamtheinternet.org is canonical) | covered |
| `namecheap.ddns_passwords` (per-domain map) | yes (same test) | yes (distinct passwords per domain) | yes (uses example.net's own password to update its A record) | covered |
| `caddy.hostnames` | yes (`website-deploy-simple`) | partial (same domain in `website-deploy-simple.test.ts`); yes (cross-TLD in cross-domain test) | yes (cross-domain test serves a hostname that isn't `hostnames[0]`) | covered |
| `iptables.exposed_services` | unclear — needs audit | — | — | **GAP** |
| `public_web` registrations across modules | partial (`website-deploy-simple.test.ts` registers auth + website on the same domain) | needs cross-domain variant | partial | **GAP** |
| `<every secret: object field>` | typically only one key | usually no | — | **AUDIT EACH** |

## Closing the gaps

- **`iptables.exposed_services`**: write an e2e that exposes two services
  on the same machine via different ports and verifies both are reachable
  from outside.
- **`public_web` cross-domain**: extend `website-deploy-simple.test.ts` (or a new
  test) to register routes on two different domains and verify each is
  served by the right backend.
- **secret object fields**: as modules using these grow (e.g. third-party
  API integrations with multiple keys), add per-key tests.

## New-module checklist

When authoring a module, list every field whose type permits multiple
values. For each, write at least one e2e or integration test that uses
**N ≥ 2** with meaningfully different values. Add a row to the table
above (or document why you've deferred it).

See `reference/MODULE_DEVELOPMENT_GUIDE.md` for the full new-module checklist.
