---
'@celilo/capabilities': major
'@celilo/cli': minor
---

Public DNS reachability, part 1 of 2: delete the ability to supply an address,
and check the result from outside the fleet.

**BREAKING (`dns_registrar`):** `RegisterHostRequest` no longer has an `ip`
field, and `DnsRegistration` no longer has one either. The address a name
resolves to is the source IP of celilo's own update, re-derived on every assert.
No caller passed `ip` — the last one that did was a defect (#643) already fixed
— so this removes a parameter whose contract could not be honoured: a supplied
address has no expiry, no re-derivation and no validation, so it is right on the
day it is passed and silently wrong from the next address change onward.

That is not hypothetical. `refresh_registrations` replayed the stored value
every 15 minutes, so rows written before #464/#466 republished a dead address
indefinitely, reporting success each time. Five public names went dark for nine
days — including `apt.celilo.computer` and the module registry — while every
in-fleet check stayed green, because the split-horizon resolver answers with an
address that IS reachable in-zone.

- **The `ip` column is dropped from `dns_registrations`, and that migration is
  the sweep.** Fixing only the write path leaves every armed legacy row armed
  until somebody redeploys the module that owns it. A migration test against a
  fixture database at the old schema covers the case e2e structurally cannot:
  it always starts from an empty database, so it can only ever hold rows the
  code under test wrote.
- **New `public_dns` audit category**, schedulable as a `builtin_check` monitor.
  Resolves every ledger name through an off-fleet resolver
  (`public_dns.resolver`, default `1.1.1.1`) and compares it against the address
  the fleet appears to come from per an echo service (`public_dns.echo_url`).
  celilo now refuses to use its own resolver for this — a check that quietly did
  would pass forever, which is the original bug one layer up. A divergence is a
  finding only once it outlives the record's own TTL, and consecutive runs that
  obtain no evidence become their own finding rather than silence.
- **`companionHostname`** — `www.<domain>` and `<domain>` are one name pair.
  Added here, as one implementation, because both the registrar (which claims
  the companion) and the web provider (which serves its redirect) must agree.
  Its consumers land in part 2.
- **The ledger keeps every consumer of a name, not the last one to assert it.**
  Rows die by FK cascade on that column, so a single value decided when a live
  record was forgotten — removing caddy from this fleet would have
  cascade-deleted names `authentik` and the site modules still serve.
- `celilo dns registrations` drops the IP column (there is none) and lists every
  consumer plus whether the name was declared or claimed as a companion.

**Part 2** (`namecheap`, `caddy`, and the e2e that proves the check fires) lands
after this publishes: a module resolves `@celilo/capabilities` from npm on
purpose — it must be checked against the copy it actually bundles and runs
(ISS-0104) — so it cannot consume `companionHostname` until this release exists.
