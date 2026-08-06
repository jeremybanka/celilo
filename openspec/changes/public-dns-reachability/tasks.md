## Status

**Proposed, NOT approved, not started (0/16).** Archive candidate: **NO**.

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

- [ ] 0.1 Unit test that pins the defect: a `refreshRegistrations` over a row with
      a stored `ip` sends that `ip`, and therefore republishes a stale address
      after the external address has moved. This test should FAIL after §1 —
      it exists to make the current behaviour explicit first, then be inverted.
- [ ] 0.2 Confirm no other consumer relies on the stored value being re-sent.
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
- [ ] 1.4 Migration test on a fixture DB containing a pre-#464-shaped row
- [ ] 1.5 Update `openspec/specs/dns-registrar/spec.md` from the delta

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

## 4. Recurrence gate

- [ ] 4.1 The gate #626 asks for: something fails when a served hostname's public
      A record does not match the fleet's current external address. §2 is that
      gate at runtime — this task is the test that proves the gate itself works,
      by feeding the check a divergent record and asserting it produces a finding
- [ ] 4.2 e2e: the simulator already models this faithfully (public authoritative
      DNS, a resolver, a firewall). A test that moves the simulated external
      address and asserts the fleet's public records follow, and that a frozen
      record is reported. Do not weaken any simulator rule to make it pass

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
