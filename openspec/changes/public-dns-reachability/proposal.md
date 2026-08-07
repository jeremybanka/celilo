## Why

celilo publishes public DNS records and then never looks at them again from
where they matter. Two consequences, one of them live.

### The bug: the periodic refresh republishes a frozen address

`refresh_registrations` re-asserts every ledger row every 15 minutes, sending
the row's stored `ip` when it has one:

```ts
// modules/namecheap/scripts/refresh-registrations.ts:71
ip: ip ?? undefined,
// apps/celilo/src/services/dns-registrations.ts:102 — what put it there
ip: request.ip ?? null,
```

Rows written before #464/#466 carry the external IP the caller passed at the
time. The refresh treats that stored value as an instruction, so it re-publishes
a dead address on every tick — permanently, and more confidently the longer it
runs. Source-IP detection (`ip` omitted) is what #464/#466 introduced and it is
correct; those changes just never migrated the rows written before them.

Observed on the live fleet while investigating #626 — the ledger and public DNS,
read minutes apart:

| fqdn | ledger `ip` | public A (@1.1.1.1) | reachable from off-fleet |
|---|---|---|---|
| `celilo.computer` | `71.36.112.98` | `71.36.112.98` | **no answer** |
| `apt.celilo.computer` | `71.36.112.98` | `71.36.112.98` | **no answer** |
| `lunacycle.net` | `71.36.112.98` | `71.36.112.98` | **no answer** |
| `www.lunacycle.net` | `71.36.112.98` | `71.36.112.98` | **no answer** |
| `nexus.lunacycle.net` | `71.36.112.98` | `71.36.112.98` | **no answer** |
| `git.celilo.computer` | `auto` | `71.36.123.107` | 200 |
| `peterbanka.org` | `auto` | `71.36.123.107` | 200 |
| `dj-incarnadine.org` | `auto` | `71.36.123.107` | 200 |
| `buildyourowninternet.dev` | `auto` | `71.36.123.107` | 200 |
| `auth.lunacycle.net` | `auto` | `71.36.123.107` | 200 |
| `git-ssh.git.celilo.computer` | `auto` | `71.36.123.107` | — |

The correlation is exact across all eleven rows, and every row's `refreshed`
timestamp was 5 minutes old. `curl --resolve` from outside the fleet confirms
`71.36.112.98` answers nothing and `71.36.123.107` answers 200. The module
registry and the apt repo were among the dark names.

This also corrects #626's framing. `setup-network.ts` *does* call `registerHost`
for every served hostname including extras, and the refresh *does* cover every
ledger row. `www.lunacycle.net` is not being skipped — it is being faithfully
refreshed to the wrong address.

### The blindness: nothing in the fleet can see any of it

Every check that exists answered "healthy" throughout:

- `caddy`'s `health_check` runs `dig ${fqdn} A +short` **on celilo-mgr**, where
  the split-horizon resolver returns a reachable internal answer. It cannot fail.
  It also only checks `hostnames[0]` — routes and extra hostnames are unchecked.
- `celilo-website`'s `health_check` does have a genuine off-fleet probe
  (isitup.org). isitup.org was itself unreachable during the outage, which by
  deliberate design (see its comment on alert noise) is recorded as *undetermined*
  and produces **no check item at all** — so the one external probe in the fleet
  went silent exactly when it was needed.
- `celilo alerts list` during the outage: one firing alert, about backups.

The split-horizon view is not the defect — in-zone clients genuinely cannot dial
the `natIp`, so the internal answer must differ. The defect is that celilo has no
notion of a check whose vantage point is *outside*, and no rule preventing an
on-fleet resolver from being mistaken for one.

### And the gate for this already existed

`modules/celilo-website/e2e/website-deploy-new-hostname.test.ts` stages 4–5 move
the firewall's WAN address, fire the real `refresh_registrations` hook, and
assert the public record follows and the ledger stays `auto`. Its header
describes this defect precisely, including a prior instance —
`git-ssh.git.celilo.computer` pinned to a dead address for 33 days, republished
~3,100 times, every one reported successful.

The fix shipped, the gate shipped, and the fleet went dark anyway.

The gate proves the *forward* invariant: a row written by the current code is
`auto` and self-heals. The failure was in rows written by the previous code, and
e2e always starts from an empty database — it cannot hold a legacy row. A suite
that starts clean cannot see a defect whose trigger is pre-existing state, so a
green gate said nothing about the installed base. That is why the migration is
the highest-value task in this change and not the tidying at the end, and it is
the strongest argument against any option here that fixes the write path without
sweeping what the old write path left behind. See `design.md` D6.

### The gap: nobody ever decided what `www` means

Four apex domains the fleet serves (`peterbanka.org`, `dj-incarnadine.org`,
`buildyourowninternet.dev`, `celilo.computer`) have `www` pointing at Namecheap
parking placeholders, because site modules declare only an apex `domain` and
nothing ever claimed `www`. That is a decision nobody made, not a bug.

It is also not a one-line fix: Namecheap's DDNS API **cannot create a record**
(`register-host.ts` surfaces "A record not found" with manual UI instructions).
Auto-claiming `www` on an apex would fail loudly on every parked domain until an
operator adds the record by hand.

### What this change is actually about

Not hostname coverage. **The write path's authority.** A refresher that can
overwrite a correct record with a stale one is worse than no refresher at all —
it converts a self-healing system (every deploy re-registers by source IP) into a
self-breaking one, and it does so on a timer, unattended, with no output anyone
reads. The `www` gap is real and is the smaller half.

Second in weight, and only because it is the thing that let the first run for
nine days: a check with no vantage point outside the fleet is not a check.

## What Changes

- **A caller can no longer supply an address at all.** **DECIDED** (`design.md`
  D1): remove `ip` from `RegisterHostRequest`, drop the `ip` column from
  `dns_registrations`, and let `refresh_registrations` always source-detect —
  which is what #464/#466 established as correct. **BREAKING** for the
  `dns_registrar` contract.

  The option space this replaced was built around `npm-cache-node` being a
  legitimate pinning caller. It is not: its `publicIp` comes from
  `public_web.getServerIp()`, which returns caddy's **zone-side** address
  (`target_ip = 10.0.10.10/24` on the live fleet), so it publishes an RFC1918
  address as a public A record and freezes it. Filed as **#643**. With no
  legitimate caller, and no way for a stored address to stay correct after the
  address moves, the parameter is a feature whose contract cannot be honoured.
- **Dropping the column *is* the migration.** Every surviving pre-#464 row with a
  non-null `ip` is a landmine that fires on the next ISP change. `run-hook caddy
  on_install` cleared the five caddy-owned rows on this fleet; a fleet whose
  armed rows belong to a module nobody redeploys stays armed until the schema
  change disarms them.
- **A public-vantage check becomes a first-class thing celilo has.** A new
  `public_dns` audit category, schedulable as a `builtin_check` monitor beside
  `machines_reachable` / `disk_space`, comparing every ledger FQDN as resolved by
  an **off-fleet resolver** against the address the fleet is actually reachable
  at. **BREAKING** for nothing; additive.
- **Missing evidence alerts.** A probe that could not run is not a pass. An
  external check that has been undetermined for N consecutive runs SHALL itself
  become a finding — the hole `celilo-website` demonstrated live.
- **An on-fleet resolver may not be used as evidence of public reachability.**
  Stated as a requirement so `caddy`'s `dig` check and its successors are
  reviewable against it, rather than each author rediscovering split-horizon.
- **`www` and the apex become one thing.** **DECIDED** (`design.md` D3): a site
  module declares either, and celilo claims the other. The name the operator
  declared fails loudly if it cannot be published; the companion is best-effort
  but is reported as a finding rather than dropped silently — a working `www`
  beside a dead apex is this same defect in miniature.

  Declaring an apex stays legal. Requiring a host label (`www`, `auth`) has the
  cleaner end state and was rejected on cost: every existing site module
  (`celilo-website`, `peterbanka-org`, `dj-incarnadine-org`, `byoi`) declares an
  apex, and renaming them changes caddy's served set and certificate list on a
  just-rolled-out fleet. The invariant worth having is that the two names never
  disagree, and claiming both delivers it without touching a manifest.
- **The `managed_domain` ensure stops keying the DDNS password by FQDN**
  (**#648**). Registering a subdomain under a not-yet-managed domain stores the
  password under `www.example.org` instead of `example.org`, which then matches
  itself exactly and sends `host=@&domain=www.example.org`. It fails loudly and
  does not self-correct. Apex-first registration has hidden it to date; claiming
  a companion name makes subdomain-first routine, so it is in scope here.
- **A re-registration stops rewriting the record's attribution.** The upsert in
  `recordDnsRegistration` overwrites `consumerModuleId`, so recovering the fleet
  with `run-hook caddy on_install` re-attributed names that `authentik`, `byoi`,
  `dj-incarnadine-org` and `peterbanka-org` introduced to `caddy`. Harmless for
  resolution, wrong for the ledger's only job as a record of who asked. Cheap to
  fix while this change is in that table anyway — see `design.md` D5.

## Capabilities

### New Capabilities
- `public-dns-reachability`: what celilo guarantees about the records it
  publishes — that a served hostname resolves publicly to an address the internet
  can reach, that this is verified from outside the fleet, and that missing
  evidence is louder than absent evidence.

### Modified Capabilities
- `dns-registrar`: the refresh's contract gains an explicit statement of *what
  value* it re-asserts (today the spec says only "re-assert each registration",
  which is precisely the ambiguity the bug lives in), plus post-assert
  verification.

## Impact

- `modules/namecheap/scripts/refresh-registrations.ts` — what the refresh sends.
- `apps/celilo/src/services/dns-registrations.ts` + a schema migration — the
  ledger's `ip` semantics and the migration of frozen rows.
- `apps/celilo/src/services/audit/` + `alerting/builtin-source.ts` — the new
  category, following the `probeMachines` → `auditMachinesReachable` shape.
- `modules/caddy/scripts/health-check.ts` — its `dns_resolution` check is
  currently incapable of failing; either it gains an off-fleet vantage or it
  stops claiming to check DNS.
- **Delivery**: the audit/monitor work is `@celilo/cli` (npm → `.deb` → apt on
  celilo-mgr); the refresh change is a `namecheap` module republish + redeploy;
  the migration ships with the cli and needs applying (ISS-0100). Three different
  paths — see `/celilo-release`.
- Related: #626 (this change's origin), #464 / #466 (source-IP detection, which
  is right and is preserved), #328 (the "registering a route makes it publicly
  resolvable" guarantee, which currently has no verification behind it).
- Filed separately as **#629**: the first-deploy ACME failure against a cached
  parked record (#626's closing note) — see `design.md` D4 for why it is separate
  and what it inherits from this change.
</content>
</invoke>
