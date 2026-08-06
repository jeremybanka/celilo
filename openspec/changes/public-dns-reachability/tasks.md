## Status

**Proposed, NOT approved, not started (0/22).** Archive candidate: **NO**.

§0's two items are checked because they are *findings*, not work: the defect is
already pinned as correct behaviour by a unit test, and an e2e gate for this
exact failure already exists and passed throughout the outage. Read design.md D6
before starting anything — it is why the task list is shaped this way.

Design work only — the branch that produced this touched no production state.
Task sizing below assumes D1=1B, D2=2B+2D, D3=3B. **If the operator picks
differently, §2 and §3 change shape** and this list should be re-cut before
anyone starts. §1 and §5 hold under every option.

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
- [ ] 0.3 Confirm no other consumer relies on the stored value being re-sent.
      Known callers passing `ip`: `npm-cache-node/scripts/setup.ts:167`. Grep
      `registerHost(` across `modules/` and record the full list in the PR — D1's
      cost depends entirely on that count.

## 1. The write path (D1 — the core of the change)

- [ ] 1.1 Record *why* a ledger row holds an address (`ip_source: auto | pinned`),
      set from whether the caller passed `ip`
- [ ] 1.2 `refresh_registrations` re-derives an `auto` row and only re-asserts a
      `pinned` one — `refresh-registrations.ts:71`
- [ ] 1.3 Schema migration: null every existing `ip` / set every row to `auto`.
      Intent was never recorded, so no row can be proven a deliberate pin, and a
      wrongly-cleared pin self-corrects in one deploy while a preserved wrong pin
      is permanent (design.md D1)
- [ ] 1.4 **Migration test against a fixture DB containing a pre-#464-shaped row.**
      This is the gate for the class that actually bit us — e2e starts from an
      empty database and therefore cannot express "a row written by an older
      celilo" (design.md D6). Highest-value test in the change
- [ ] 1.5 Invert `refresh-registrations.test.ts:28` and its siblings at :53/:63 —
      they are the sharpest signal that §1.2 landed
- [ ] 1.6 Update `openspec/specs/dns-registrar/spec.md` from the delta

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
- [ ] 4.4 e2e for the legacy case — **only if** the carve-out in design.md D6 is
      accepted. It requires seeding a ledger row in the shape an older celilo
      wrote, which is adjacent to CLAUDE.md's prohibition on pre-seeding the
      celilo DB. The argument for it: the seeded row *is* the system under test,
      not a shortcut past deploying a provider. Skip this and rely on §1.4 if the
      operator would rather not blur that line — say which, in the PR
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
