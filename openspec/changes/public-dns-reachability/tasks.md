## Status

**Implemented, 38/38, shipping as TWO PRs.** Archive candidate: **YES** once
both have merged.

Split because a module resolves `@celilo/capabilities` from npm deliberately —
it must be checked against the copy it actually bundles and runs (ISS-0104) —
so `namecheap` and `caddy` cannot consume `companionHostname` until the
capability release exists.

- **Part 1** — the `dns_registrar` contract, the framework (`public_dns` check,
  ledger, migrations) and the specs. Publishes `@celilo/capabilities`.
- **Part 2** — `namecheap`, `caddy`, the rig's off-fleet resolver + echo
  service, and the e2e that proves the check fires (§3, §4, §5.3, §2.7).

§0's two items are checked because they are *findings*, not work: the defect is
already pinned as correct behaviour by a unit test, and an e2e gate for this
exact failure already exists and passed throughout the outage. Read design.md D6
before starting anything — it is why the task list is shaped this way.

Design work only — the branch that produced this touched no production state.

**Every section is settled** — D1, D2, D3 and D5 were decided with the operator
on 2026-08-06; design.md records what each rejected and why, so it is not
re-proposed. Nothing here is waiting on a decision.

**Ordering constraint, from the D3 probe:** §2 must land before §3 can be
trusted. Namecheap reports `ErrCount 0` for a `www` update it does not apply, so
a companion claim cannot report its own failure — resolution from outside the
fleet is the only signal. Building §3 first would ship a feature that believes it
worked.

**Capabilities touched:** `dns-registrar`, `public-dns-reachability` (new)

**Origin:** #626. The live outage that surfaced during the design (five public
names dark, including the apt repo and module registry) was reported to the
operator and fixed by them with `celilo module run-hook caddy on_install`; it is
not part of this work.

## 0. Prove the mechanism before changing it

- [x] 0.1 **The defect is already pinned as correct behaviour** —
      `modules/namecheap/scripts/refresh-registrations.test.ts:28`, *"re-sends
      every registration with its stored ip"*, passes today. No new test is
      needed to establish the current behaviour; §1 must **invert** this one.
      If it does not change, D1 did not land.
- [x] 0.2 **The e2e gate already exists and is good** —
      `modules/celilo-website/e2e/website-deploy-new-hostname.test.ts` stages 4–5
      move the firewall WAN address, fire the real `refresh_registrations` hook,
      and assert the record follows and the ledger stays `auto`. Do **not** write
      a second WAN-move e2e; extend this file (§5). Read design.md D6 before
      touching it — the reason it passed throughout a nine-day outage is the
      load-bearing insight of this change.
- [x] 0.3 **Only one caller passes `ip`** — `npm-cache-node/scripts/setup.ts:167`,
      and it is a defect (#643), not a legitimate pin. That is what decided D1.

## 1. The write path (D1 — DECIDED, and the core of the change)

Delete the ability to supply an address. Do these in order — 1.1 is what makes
the rest self-locating.

- [x] 1.1 Remove `ip` from `RegisterHostRequest`
      (`packages/capabilities/src/dns-registrar.ts`). **Delete the field, don't
      deprecate it** — leaving `ip?` in the type keeps the failure representable
      and blinds `tsc` to the remaining callers (Rule 3.9). The compile errors
      that follow are the task list for 1.2–1.3
- [x] 1.2 `namecheap`: `registerHost` stops forwarding `ip`; `sendDdnsUpdate`'s
      `ip` param goes with it (`register-host.ts`, `ddns-core.ts`)
- [x] 1.3 ~~`npm-cache-node/scripts/setup.ts:167` → `registerHost({ fqdn })`~~ —
      **already fixed on main** before this branch started. #643 landed
      separately: `setup.ts` now calls `registerPublicDns({ fqdn })` with a
      comment citing #626, and no caller anywhere passes `ip`. The type
      deletion in 1.1 produced no compile error here, which is the check that
      it is genuinely done rather than merely absent
- [x] 1.4 `refresh_registrations` always source-detects — delete
      `ip: ip ?? undefined` (`refresh-registrations.ts:71`) and the `ip` field of
      `DnsRegistration`
- [x] 1.5 Framework: `recordDnsRegistration` stops writing `ip`
      (`dns-registrations.ts:102`), `DnsRegistrationRow.ip` goes, and
      `celilo dns registrations` drops the column (`cli/commands/dns.ts`)
- [x] 1.6 **Schema migration: drop `dns_registrations.ip`.** This is the sweep —
      every armed legacy row disarms with the schema change rather than waiting
      for someone to redeploy the module that owns it
- [x] 1.7 **Migration test against a fixture DB containing a pre-#464-shaped row.**
      The gate for the class that actually bit us — e2e starts from an empty
      database and cannot express "a row written by an older celilo"
      (design.md D6). Highest-value test in the change
- [x] 1.8 `refresh-registrations.test.ts` — :28 (*"re-sends every registration
      with its stored ip"*), :53 and :63 assert the deleted behaviour. Rewrite;
      they are the sharpest signal 1.4 landed
- [x] 1.9 Update `openspec/specs/dns-registrar/spec.md` from the delta
- [x] 1.10 `website-deploy-new-hostname.test.ts` — delete the three
      `ledgerIpFor(...) === 'auto'` assertions (:222, :225, :285) and the helper
      (:99), which scrapes the dropped column. Their invariant becomes a
      structural impossibility rather than a runtime check, which is a strict
      upgrade. **Keep stages 4–5 otherwise** — the WAN-move + refresh assertions
      are still exactly right and still the gate

## 2. The public-vantage check (D2 — DECIDED)

- [x] 2.1 `public_dns` drift category + a pure `auditPublicDns({records, probe})`
      in the `probeMachines` → `auditMachinesReachable` shape. Framework code, not
      a provider hook — a registrar checking its own work is self-agreement
- [x] 2.2 The probe: resolve each ledger FQDN via an **explicitly named off-fleet
      resolver** (1.1.1.1 / 8.8.8.8, configurable). This is the one place where
      reaching for the default resolver reintroduces the original bug one layer
      up — assert in a test that the resolver is not the fleet's
- [x] 2.3 The expectation comes from an **echo service**. Not the DDNS response
      (self-agreement) and not ledger consensus (makes one external address
      load-bearing in the checker — design.md D2). The echo service's own outage
      is *undetermined*, never *pass*
- [x] 2.4 **TTL-aware hysteresis**: a divergence is a finding only once it
      outlives the record's own TTL. Fleet records measure 180s, so alerting on
      first divergence would page on every ISP re-lease
- [x] 2.5 Add `public_dns` to `SCHEDULABLE_BUILTIN_CHECKS` and confirm it produces
      a monitor, an alert key and an escalation path like its peers
- [x] 2.6 Undetermined-evidence counting: N consecutive undetermined results
      become their own finding, distinct from "unreachable"
- [x] 2.7 `modules/caddy/scripts/health-check.ts` — `dns_resolution` runs `dig`
      against the split-horizon resolver and cannot fail, and only covers
      `hostnames[0]`. Either give it an off-fleet vantage or stop calling it a
      DNS check

## 3. `www` and the apex are one thing (D3 — DECIDED)

- [x] 3.1 Claiming a name claims its companion: declaring `<domain>` also claims
      `www.<domain>`, and declaring `www.<domain>` also claims `<domain>`. Either
      may be declared — no manifest migration (design.md D3)
- [x] 3.2 The **declared** name fails loudly if it cannot be published. The
      **companion** is best-effort and MUST NOT fail the deploy
- [x] 3.3 A companion that could not be claimed becomes a `public_dns` finding
      with the manual remediation — best-effort must not mean silent, or it is
      #626 in miniature
- [x] 3.4 caddy serves the companion. Decide redirect-vs-same-content when
      implementing; a 301 to the declared name is the conventional choice and
      keeps one canonical name for certificates and logs
- [x] 3.5 **Probe settled against production Namecheap (2026-08-06): the DDNS API
      returns `ErrCount 0` for a `www` update and does not apply it.** Both
      authoritative servers still serve the old value a minute later. Not
      `A record not found` — a silent no-op reporting success. See design.md D3
- [x] 3.6 **Therefore the companion claim cannot report its own failure.** §2 is a
      hard prerequisite of §3, not a parallel workstream: the only signal that a
      companion was not claimed is resolution from outside the fleet
- [x] 3.7 A provider's success response is not evidence of publication — new
      requirement in the `dns-registrar` delta. Nothing may report a name as
      publicly reachable on the strength of a `HookResult` alone

## 4. The ensure keys the password wrong (#648 — folded in)

In scope because 3.1 makes subdomain-first registration routine, which is the
only path that reaches this defect.

- [x] 4.1 `register-host.ts:45-55` — the `managed_domain` throw passes `value: fqdn`.
      The ensure needs the **registrable domain**, which the provider cannot derive
      from a string without a public-suffix list; that is why it is asking a human
- [x] 4.2 `modules/namecheap/manifest.yml` — the ensure prompt names the domain it
      is about to key on, so a wrong answer is visible before it is stored
- [x] 4.3 Recovery: a wrong key must be correctable without hand-editing the
      secret. Today re-running re-fires the same ensure and rewrites the same
      wrong key
- [x] 4.4 Unit test: run the ensure for `sub.example.org` against an empty
      `ddns_passwords` and assert the resulting key is `example.org`

## 5. Recurrence gates

Read design.md D6 first — it lays out which layer each gate belongs at and why
the existing e2e gate passed throughout the outage.

- [x] 5.1 The gate #626 asks for, at the unit layer: feed `auditPublicDns` a
      divergent record and assert it produces a finding. Pure function over an
      injected probe, no network
- [x] 5.2 Assert the check's resolver is **not** the fleet's. This is the
      original bug one layer up: a `public_dns` check that quietly uses the
      default resolver would pass forever, exactly like caddy's `dig` does today
- [x] 5.3 e2e — **extended** `website-deploy-new-hostname.test.ts` (no new file).
      Two stages, as a pair: **5** is the positive control (public DNS correct →
      the check finds nothing; a check that cries wolf on a healthy fleet is
      worse than none), and **6** moves the WAN address and asserts the check
      REPORTS the divergence and names the hostname, *before* the refresh
      repairs it — then that it goes quiet again afterwards.

      Required two additions to the rig, because the topology could not express
      the question: a **second public resolver** (`SIMULATOR_IPS.PUBLIC_RESOLVER`
      — `system init` points celilo at comcast-resolver, and celilo refuses a
      resolver it already uses, so there was no off-fleet vantage to check
      from) and an **ip-echo service** (`SIMULATOR_IPS.IP_ECHO`, the rig's
      api.ipify.org) for the expectation. Both are ordinary
      `internet-external` simulators and the existing recurrence gate
      (`src/public-sim-routes.test.ts`) covers them.

      Three findings from actually running it, none of which reading the code
      would have produced:
      - Both new simulators shipped without the ISP-edge return route, so every
        reply to the customer was blackholed. celilo recorded that correctly as
        *undetermined* — never as a pass — so the check went QUIET rather than
        failing, and the first green run of stage 5 was green for the wrong
        reason. The repo's own static gate had already caught it; running it
        earlier would have saved a cycle.
      - The TTL hysteresis is real and visible: with the site deployed moments
        earlier, a genuine divergence is correctly suppressed until it outlives
        the record's TTL. Stage 6 polls for the finding to appear rather than
        asserting instantly.
      - A comment containing backticks inside the internal resolver's UNQUOTED
        heredoc executes as a command substitution — the trap that file's own
        comment warns about.
- [x] 5.4 ~~e2e for the legacy case, needing a seeded ledger row~~ — **moot under
      D1's decision.** With the column dropped there is nothing to seed, so the
      carve-out from CLAUDE.md's pre-seeding prohibition is not needed and §1.7's
      migration test covers the class alone. One of the nicer consequences of
      deleting rather than flagging
- [x] 5.5 Do not weaken any simulator rule to make any of the above pass. The
      DDNS simulator already honours `ip=` when given and does real source-IP
      detection when omitted (`packages/e2e/simulators/namecheap-ddns/server.ts`),
      so this defect is faithfully reproducible as-is

### Running them

- The refresh change lands in `modules/namecheap/scripts/` — module TypeScript,
  so `cele2e build-infra` is **not** required for it. It **is** required if
  `packages/e2e/simulators/`, `config/` or `docker/` are touched, or for any
  `@celilo/cli` change that install.sh fetches (§2 is cli code — assume rebuild)
- Targeted run while iterating: `cele2e run website-deploy-new-hostname`. Poll
  `cele2e status --json` first (exit 3 = busy); iterate against a `--keep` stack
  rather than re-firing
- `cele2e run --all` before merge — §1 changes a path every fronted module
  depends on

## 6. Attribution (D5 — small, independent)

- [x] 6.1 Keep **every** consumer of an FQDN, not the last one to assert it
      (design.md D5). Not the cheaper stop-overwriting fix: rows die by FK cascade
      on `consumerModuleId` (`schema.ts:607`), so a single value decides when a
      live record is forgotten
- [x] 6.2 The cascade drops a row when its **last** consumer is removed. Today,
      removing `caddy` from this fleet would cascade-delete nearly every
      registration, including names `authentik` and the site modules still serve
- [x] 6.3 Migration for existing rows: the recovery re-attributed four names to
      `caddy`, so the current single values are known-wrong for those. Seed the
      set from the live table and accept that the pre-recovery attribution is not
      recoverable — record that in the migration rather than pretending otherwise

## Not in this change

- **The first-deploy ACME failure against a cached parked record** (#626's
  closing note) — filed as **#629**; see design.md D4 for why it is separate. It
  should land *after* this and reuse §2's probe as a gate rather than an alarm.
- **Registrar API support beyond DDNS** (design.md D3, option 3D) — would unlock
  auto-claiming `www` and record deletion on teardown. Its own proposal.
</content>
