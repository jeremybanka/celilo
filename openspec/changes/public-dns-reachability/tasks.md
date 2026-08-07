## Status

**Proposed, D1 decided, not started (0/26).** Archive candidate: **NO**.

§0's two items are checked because they are *findings*, not work: the defect is
already pinned as correct behaviour by a unit test, and an e2e gate for this
exact failure already exists and passed throughout the outage. Read design.md D6
before starting anything — it is why the task list is shaped this way.

Design work only — the branch that produced this touched no production state.

**§1 is settled** — D1 was decided with the operator (delete the ability to
supply an address; see design.md D1). §2 and §3 are sized against D2=2B+2D and
D3=3B and **should be re-cut if those land differently**. §5 holds regardless.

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
      a second WAN-move e2e; extend this file (§4). Read design.md D6 before
      touching it — the reason it passed throughout a nine-day outage is the
      load-bearing insight of this change.
- [x] 0.3 **Only one caller passes `ip`** — `npm-cache-node/scripts/setup.ts:167`,
      and it is a defect (#643), not a legitimate pin. That is what decided D1.

## 1. The write path (D1 — DECIDED, and the core of the change)

Delete the ability to supply an address. Do these in order — 1.1 is what makes
the rest self-locating.

- [ ] 1.1 Remove `ip` from `RegisterHostRequest`
      (`packages/capabilities/src/dns-registrar.ts`). **Delete the field, don't
      deprecate it** — leaving `ip?` in the type keeps the failure representable
      and blinds `tsc` to the remaining callers (Rule 3.9). The compile errors
      that follow are the task list for 1.2–1.3
- [ ] 1.2 `namecheap`: `registerHost` stops forwarding `ip`; `sendDdnsUpdate`'s
      `ip` param goes with it (`register-host.ts`, `ddns-core.ts`)
- [ ] 1.3 `npm-cache-node/scripts/setup.ts:167` → `registerHost({ fqdn })`. This
      is #643's fix falling out for free; drop the `getServerIp()` call and its
      wrong comment at :116–119
- [ ] 1.4 `refresh_registrations` always source-detects — delete
      `ip: ip ?? undefined` (`refresh-registrations.ts:71`) and the `ip` field of
      `DnsRegistration`
- [ ] 1.5 Framework: `recordDnsRegistration` stops writing `ip`
      (`dns-registrations.ts:102`), `DnsRegistrationRow.ip` goes, and
      `celilo dns registrations` drops the column (`cli/commands/dns.ts`)
- [ ] 1.6 **Schema migration: drop `dns_registrations.ip`.** This is the sweep —
      every armed legacy row disarms with the schema change rather than waiting
      for someone to redeploy the module that owns it
- [ ] 1.7 **Migration test against a fixture DB containing a pre-#464-shaped row.**
      The gate for the class that actually bit us — e2e starts from an empty
      database and cannot express "a row written by an older celilo"
      (design.md D6). Highest-value test in the change
- [ ] 1.8 `refresh-registrations.test.ts` — :28 (*"re-sends every registration
      with its stored ip"*), :53 and :63 assert the deleted behaviour. Rewrite;
      they are the sharpest signal 1.4 landed
- [ ] 1.9 Update `openspec/specs/dns-registrar/spec.md` from the delta
- [ ] 1.10 `website-deploy-new-hostname.test.ts` — delete the three
      `ledgerIpFor(...) === 'auto'` assertions (:222, :225, :285) and the helper
      (:99), which scrapes the dropped column. Their invariant becomes a
      structural impossibility rather than a runtime check, which is a strict
      upgrade. **Keep stages 4–5 otherwise** — the WAN-move + refresh assertions
      are still exactly right and still the gate

## 2. The public-vantage check (D2)

- [ ] 2.1 `public_dns` drift category + a pure `auditPublicDns({records, probe})`
      in the `probeMachines` → `auditMachinesReachable` shape
- [ ] 2.2 The probe itself: resolve each ledger FQDN via an **explicitly named
      off-fleet resolver**. This is the one place where reaching for the default
      resolver reintroduces the original bug one layer up — assert the resolver
      is not the fleet's in a test
- [ ] 2.3 Decide and implement the expectation (design.md D2: DDNS response /
      echo service / ledger consensus). Consensus needs no external dependency
      and is worth trying first
- [ ] 2.4 Add `public_dns` to `SCHEDULABLE_BUILTIN_CHECKS` and confirm it
      produces a monitor, an alert key and an escalation path like its peers
- [ ] 2.5 Undetermined-evidence counting (D2 / option 2D): N consecutive
      undetermined results become their own finding, distinct from "unreachable"
- [ ] 2.6 `modules/caddy/scripts/health-check.ts` — `dns_resolution` runs `dig`
      against the split-horizon resolver and cannot fail, and only covers
      `hostnames[0]`. Either give it an off-fleet vantage or stop calling it a
      DNS check

## 3. `www` (D3 — the smaller half)

- [ ] 3.1 Extend the check to report, for every served apex, what `www.<apex>`
      resolves to and whether the fleet owns it
- [ ] 3.2 The remediation text must include the manual Namecheap step — DDNS
      cannot create a record (`register-host.ts` `isRecordNotFound`), so this
      finding is actionable by a human, not by celilo
- [ ] 3.3 Record the decision per apex-owning module. Event-bus interview, never
      a stdin prompt (CLAUDE.md). Only if D3=3C

## 4. Recurrence gates

Read design.md D6 first — it lays out which layer each gate belongs at and why
the existing e2e gate passed throughout the outage.

- [ ] 4.1 The gate #626 asks for, at the unit layer: feed `auditPublicDns` a
      divergent record and assert it produces a finding. Pure function over an
      injected probe, no network
- [ ] 4.2 Assert the check's resolver is **not** the fleet's. This is the
      original bug one layer up: a `public_dns` check that quietly uses the
      default resolver would pass forever, exactly like caddy's `dig` does today
- [ ] 4.3 e2e — **extend** `website-deploy-new-hostname.test.ts`, do not start a
      new file. Stage 5 already moves the WAN address (180s); a new stage after
      it can assert the `public_dns` check *reports* a divergence rather than
      only that the record self-heals. Reuses the topology and the fault
      injection already there
- [x] 4.4 ~~e2e for the legacy case, needing a seeded ledger row~~ — **moot under
      D1's decision.** With the column dropped there is nothing to seed, so the
      carve-out from CLAUDE.md's pre-seeding prohibition is not needed and §1.7's
      migration test covers the class alone. One of the nicer consequences of
      deleting rather than flagging
- [ ] 4.5 Do not weaken any simulator rule to make any of the above pass. The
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

## 5. Attribution (D5 — small, independent)

- [ ] 5.1 `recordDnsRegistration`'s upsert stops overwriting `consumerModuleId`
      (or records the set of consumers). Independent of D1/D2/D3 — can land alone

## Not in this change

- **The first-deploy ACME failure against a cached parked record** (#626's
  closing note) — filed as **#629**; see design.md D4 for why it is separate. It
  should land *after* this and reuse §2's probe as a gate rather than an alarm.
- **Registrar API support beyond DDNS** (design.md D3, option 3D) — would unlock
  auto-claiming `www` and record deletion on teardown. Its own proposal.
</content>
