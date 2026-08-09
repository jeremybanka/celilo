# Design — public DNS reachability

Six decisions. Each lists the options I could defend, what each costs, and where
I am guessing rather than reporting.

**D1, D2 and D3 are decided** (2026-08-06, with the operator):

- **D1** — delete the ability to supply an address to `registerHost` at all.
- **D2** — a framework `public_dns` audit category checked from an off-fleet
  resolver, expectation from an echo service, with TTL-aware hysteresis and
  undetermined-evidence counting. No off-fleet prober yet.
- **D3** — `www` and the apex are one thing: declare either, celilo claims the
  other. The declared name fails loudly; the companion is best-effort but
  reported. **#648** folded in, since this decision widens the path it sits in.

- **D5** — the ledger keeps every consumer of a name, not the last one to assert
  it. Rows die by FK cascade on that column, so a single value decides when a
  live record is forgotten.

**D4** is filed as #629. **D6** needs no decision — it is the testing picture,
and the reason §1's migration outranks everything else.

**One finding changed a decision after it was made:** probing production Namecheap
(D3) showed the DDNS API returns `ErrCount 0` for a `www` update and does not
apply it. A provider's success response is therefore not evidence of publication,
which makes D2's check a hard prerequisite of D3 rather than a parallel
workstream.

Findings are marked **F** (verified against the code or the live fleet) and
judgment calls **J** (my opinion, and you may hold the opposite reasonably).

---

## D1 — What value does the refresh re-assert? — DECIDED: none, because there is none

**Decided by the operator, 2026-08-06: delete the ability to supply an address at
all.** No `ip` parameter, no stored column, no pin. What follows is the reasoning
and the consequences; the option space that used to be here is recorded at the
bottom so nobody re-proposes it.

### The reasoning

**F.** A "pin" was never a celilo concept. The term is this document's; the state
is just `dns_registrations.ip IS NOT NULL`, which is set from whatever a caller
passed (`dns-registrations.ts:102`, `ip: request.ip ?? null`). There is no flag,
no intent record, and therefore no way to tell a deliberate pin from an accident.

**F.** Nothing legitimately pins. The single caller passing `ip` today is
`npm-cache-node/scripts/setup.ts:167`, and it is itself a defect: its `publicIp`
comes from `public_web.getServerIp()`, which returns `config.target_ip` — caddy's
**zone-side container address** (`10.0.10.10/24` on the live fleet). It publishes
an RFC1918 address as a public A record and then freezes it. Filed as #643.

An earlier draft of this section treated that call as the legitimate case that
made "always source-detect" unsafe, and built five options around it. That was
wrong — inferred from the variable's name without tracing it. There is no such
case.

**J, and the load-bearing argument.** Even a correct pin cannot stay correct. A
stored address has no expiry, no re-derivation and no validation, so it is right
until the address moves and silently wrong forever after. This is not a feature
with no users yet; it is a feature whose contract cannot be honoured. The
operator's framing: *useful 0% of the time, destructive 100% of the time.*

### What gets deleted

- **`ip` from `RegisterHostRequest`.** Not merely from the refresh's use of it.
  Leaving `ip?` in the type keeps the failure representable — a record correct on
  day one and then frozen — and blinds `tsc` to the callers that still pass it
  (Rule 3.9). Deleting the field makes `npm-cache-node` fail to compile, which is
  the intended mechanism: it is the only caller, it is already a defect, and the
  compile error routes it to #643's fix.
- **The `ip` column from `dns_registrations`.** Dropped, not repurposed. Storing
  the registrar's *observed* published address instead was considered and
  rejected by the operator: it is a footgun (a stored address is one careless
  read away from becoming an instruction again) and it caches something
  observable on demand. The ledger's job narrows to *which module asked for which
  name*.
- **`refresh_registrations`' `ip: ip ?? undefined`.** With nothing to send, the
  refresh always source-detects, which is what #464/#466 established as correct.

### Consequences worth stating

**The whole class becomes unrepresentable rather than merely unlikely.** There is
no value to store, so nothing to go stale, nothing to migrate again, and no
`ip_source` flag to get wrong. This is a smaller change than any option
previously listed here and a stronger one.

**The migration is unchanged and is still the highest-value task.** Dropping the
column *is* the sweep — every armed legacy row disarms with the schema change
rather than waiting for someone to redeploy the module that owns it. See D6 for
why that matters more than it looks.

**We lose the evidence that diagnosed this outage, and that is fine.** The
correlation between the ledger's stored addresses and public DNS is what cracked
it. After the change that divergence cannot exist, and the comparison actually
worth having — public DNS versus current ingress — never had either side in this
table. D2 is what goes and finds it out.

**Three e2e assertions become unnecessary.**
`website-deploy-new-hostname.test.ts:222`, `:225` and `:285` assert
`ledgerIpFor(...) === 'auto'` — that a registration was published without a
caller-supplied address. That invariant moves from a runtime assertion to a
structural impossibility, which is a strict upgrade. The `ledgerIpFor` helper
(`:99`) scrapes the second column and must go with them.

### Recorded so it is not re-proposed

Rejected: `ip_source: auto | pinned` (names the distinction but still permits the
stale copy); storing a derivation rather than a value (the right generalisation
of #464/#466, but machinery for zero callers); keeping `ip` while ignoring it in
the refresh (split-brain — correct at registration, never refreshed correctly);
and repurposing the column to hold the observed address (above).

If a real case ever appears — a fleet publishing an address that is not its own
egress, multi-homed or fronted by a third party — add the parameter back then,
with that case to design against. YAGNI.

## D2 — Where does the evidence of public reachability come from? — DECIDED

**Decided with the operator, 2026-08-06:** a framework `public_dns` audit category
(2B), an echo service for the expectation, undetermined-evidence counting (2D),
and no off-fleet prober for now.

**F.** Nothing in the fleet currently produces any such evidence. Enumerated:

| check | vantage | can it fail? |
|---|---|---|
| `caddy` `health_check` `dns_resolution` | `dig` on celilo-mgr → split-horizon resolver | no, and it only checks `hostnames[0]` |
| `caddy` `health_check` `http_responding` | `localhost` + `Host:` header | no |
| `celilo-website` `health_check` `internal_http` | fetch from celilo-mgr | no |
| `celilo-website` `health_check` `external_reachability` | isitup.org | yes — but see below |
| `monitor` `machines_reachable` / `disk_space` / `backups` | on-fleet | not about this |

**F.** The one real external probe is also the one that failed. isitup.org was
itself unreachable during the outage; its handler deliberately records that as
*undetermined* — logged, **not** a check item — because a prober outage once
paged three modules at once. That reasoning is correct about noise and wrong
about staleness: the result is that a real outage produced complete silence.

The generalisable rule, and the most portable thing in this document:

> **Evidence that went missing must be louder than evidence that says "bad".**
> A probe that could not run is not a pass. Absence must be counted, and after
> N consecutive absences it is itself the finding.

### What runs, and where

A **framework audit category**, not a provider hook. `public_dns` joins the
existing shape — `probeMachines` → `auditMachinesReachable` →
`SCHEDULABLE_BUILTIN_CHECKS` → monitor → alert → escalation — so it is
provider-agnostic (a second registrar inherits it), it unit-tests as a pure
function over an injected probe, and it reports where an operator already looks.

Explicitly **not** in `namecheap`'s `health_check`: that would be per-registrar
code, duplicated by the next provider, and a registrar checking its own work is
the self-agreement problem below.

Each run resolves every ledger FQDN through an **off-fleet resolver** (1.1.1.1 /
8.8.8.8, configurable) and compares against the expectation. Forcing the resolver
is load-bearing and is stated as a requirement rather than left to a code
comment — a `public_dns` check that quietly used the fleet's resolver would pass
forever, which is the original bug one layer up.

### Where the expectation comes from: an echo service

**Rejected — self-agreement (option 2A).** The DDNS response carries `<IP>`, the
address the registrar actually published, and `sendDdnsUpdate` already returns it
for free. But comparing what you published against what you asked to publish is
self-agreement: for `www.lunacycle.net` the registrar would have answered
`71.36.112.98` and the check would have passed. Free, fresh, and blind to exactly
the failure we had.

**Rejected — consensus among ledger rows (operator).** "All rows agree with each
other; the minority is the finding" needs no external truth, but it makes *one
external address for the whole fleet* load-bearing in the checker, and cannot
distinguish "this row is wrong" from "this row is legitimately on a different
ingress". It would punish the topology we want to keep open.

**Chosen — an echo service.** An independent third party reports the address the
fleet appears to come from. Adds a dependency, which is precisely what 2D is for:
its outage is *undetermined*, never *pass*.

**Worth knowing, not blocking (J):** D1's decision already makes a single external
address structural, not merely assumed — source detection publishes the address
our DDNS update came from, which is celilo-mgr's egress, for every name. A name
that should resolve to a different ingress is currently inexpressible. Rejecting
consensus keeps the *checker* from hard-coding that assumption; if multi-ingress
ever matters it needs a real mechanism in the registrar contract, not the deleted
`ip` parameter back.

### Hysteresis: do not alert inside one TTL

**F, measured.** Fleet records carry a **180s** TTL; Namecheap's parked records
carry **1799s**:

```
celilo.computer      180  IN A 71.36.123.107   ← DDNS-managed
git.celilo.computer  180  IN A 71.36.123.107
www.peterbanka.org  1799  IN A 1.2.23.4        ← parked
```

So a legitimate address change produces a genuinely divergent public record for
up to ~3 minutes. Alerting on first divergence would page on every ISP re-lease.

The check SHALL therefore require divergence to **persist beyond the record's own
TTL** before it becomes a finding. In steady state a divergence means the service
really is unreachable and should page; inside one TTL of a change it means
propagation, and means nothing. Same counting machinery as 2D, pointed at a
different absence.

### Option 2C — an off-fleet HTTP prober: not now

A probe outside the fleet fetching `https://<fqdn>/` for every served hostname is
the only option that validates the whole chain — DNS *and* DNAT *and* TLS *and*
caddy — and would have said "the apt repo is dark" in one line.

**Deferred (operator).** It needs real infrastructure to own and its own
reachability story (what watches the watcher). If an `external`-zone VPS is stood
up for other reasons, this should attach to it as an **optional capability
dependency** — present, the fleet gets whole-chain verification; absent, the
`public_dns` check stands alone. Not built now. YAGNI.

### Option 2D — make undetermined evidence expire: accepted

An external check returning *undetermined* records that, and N consecutive
undetermined results become a finding — distinct from "unreachable". Small,
closes the hole demonstrated live, and preserves the anti-noise reasoning that
created it (one prober blip is still silent). It is the difference between "we
were not told" and "we could not have been told".

---

## D3 — Does owning an apex mean owning `www`? — DECIDED: yes, both ways

**Decided with the operator, 2026-08-06.** `www.<domain>` and `<domain>` are one
thing. A site module may declare **either**, and celilo claims the other.

### The reasoning

Doctrine of least surprise. Nobody is surprised that `www.foo.com` and `foo.com`
reach the same place — that is simply what a domain does, and celilo's job is
rational defaults. Supporting them as *different* sites is conceivable and is
YAGNI; nobody has asked, and the cost of assuming they go together is a
redirect.

**Either name may be declared.** The alternative considered was to disallow
declaring an apex and require an actual host label (`www`, `auth`), so "you get
the apex for free" is the only path. It has the cleaner end state and was
rejected on cost: `celilo-website` declares `domain: celilo.computer`, as do
`peterbanka-org`, `dj-incarnadine-org` and `byoi`. Enforcing it means renaming
every existing site module, which changes caddy's served set and its certificate
list, on a fleet that was just rolled out. The surprising thing being eliminated
is *the apex and `www` disagreeing* — and claiming both, whichever is named,
eliminates it without touching a manifest. The One Right Way lives in the
behaviour rather than in what an operator is allowed to type.

### The asymmetry that makes it safe

The two names are not equally load-bearing, and treating them identically gets
one of them wrong:

- **The name the operator declared** — hard failure if it cannot be published.
  They asked for it; a deploy reporting success on a name that was never
  published is the precise lie this whole change exists to remove.
- **The companion claimed on their behalf** — best effort. Failing a deploy over
  a name nobody requested is punitive, and the site they asked for works.

**But best-effort is not silent.** A working `www` beside a dead apex is the
#626 shape in miniature — publicly broken, locally invisible. So a companion
that could not be claimed becomes a finding in D2's `public_dns` check, carrying
the remediation ("add an A record for `@`; celilo claims it on the next
assert"). The deploy proceeds; the gap is visible.

This is deliberately adjacent to the rejected detect-and-report option. What was
rejected was *reporting as the answer to `www`*; this is a reporting layer
underneath a claiming behaviour, and it exists because the operator's
"attempt, don't break" would otherwise reintroduce a quiet partial.

### On the registrar's ability to claim `www` — probed, and worse than either guess

**F, tested against production Namecheap 2026-08-06.** A DDNS update for
`host=www&domain=peterbanka.org&ip=1.2.23.5` returns:

```xml
<IP>1.2.23.5</IP>
<ErrCount>0</ErrCount>
```

and **does not change the record.** Both authoritative servers, checked a minute
later, still serve the original value:

```
dns1.registrar-servers.com   1799  1.2.23.4     ← www, unchanged after a "successful" update
dns2.registrar-servers.com   1799  1.2.23.4
dns1.registrar-servers.com    180  71.36.123.107 ← apex, DDNS-managed, tracks correctly
```

Two earlier readings were both wrong. The design doc claimed `www` cannot be
claimed because DDNS cannot *create* a record — an inference, and the stated
failure mode (`A record not found`) is not what happens. The operator's counter
— that `www` exists as an A record and is therefore updatable — is the natural
reading and is also wrong. The truth is the third option nobody proposed: **the
API reports success and silently does nothing.**

The likely mechanism (unconfirmed, and it does not change the design): the parked
`www` is a URL-redirect record, which Namecheap renders in DNS as an A record
pointing at their redirect infrastructure — hence the 1799s TTL against the
apex's 180s — and the DDNS endpoint accepts an update for it that it cannot
apply.

### What that does to the failure model

This is not a detail about one registrar. It breaks the reporting half of the
decision above.

D3 says the companion is best-effort **but reported**. That reporting assumed a
claim that fails says so. Here it does not: celilo would call `registerHost`,
receive success, write a ledger row, log `DNS registered: www.peterbanka.org`,
and report nothing — while the public record still points at a parking
placeholder. A working apex beside a dead `www` that the fleet *believes* it
owns is #626 exactly, reproduced by the fix for #626.

Three consequences, in order of importance:

1. **A provider's success response is not evidence of publication.** It is a
   claim about an API call. This belongs in the `dns_registrar` spec as a stated
   requirement, not as folklore — it is the same rule as CLAUDE.md's "verify the
   contract, not the verdict", and this is the second time in one investigation
   that a green signal has been wrong about the artifact.
2. **D2's `public_dns` check is not a nice-to-have for D3 — it is the only thing
   that can catch this**, because it is the only proposed component that looks at
   what the internet actually resolves. The companion claim cannot be trusted to
   report its own failure, so the check has to. That makes §2 a hard prerequisite
   of §3 rather than a parallel workstream.
3. **This retroactively confirms rejecting option 2A.** Verifying inside
   `refresh_registrations` using the DDNS response would have compared
   `<IP>1.2.23.5</IP>` against itself and passed, while the record said something
   else entirely. The response is not merely self-agreeing — here it is false.

The design otherwise stands unchanged. A companion that cannot be claimed is
reported rather than fatal; the probe only established that "cannot be claimed"
is detected by resolution, never by the registrar's answer.

### Rejected — registrar API support beyond DDNS

Using Namecheap's full API to *create* records (rather than only update them)
would make the companion claim unconditional and would separately fix the
never-delete-on-teardown hole the `dns_registrations` schema comment notes.

**Dead on a fact from the operator:** Namecheap's API requires allow-listing the
calling source IP, and this fleet's source address changes constantly. The same
dynamic address that makes source-IP detection the right mechanism for DDNS makes
the allowlisted API unusable. Not "a larger change for later" — a non-starter.

### Adjacent and now in scope: the ensure keys the password wrong

Claiming a companion makes *multi-name registration on one domain* routine, and
subdomain-first registration much more likely. That path contains a live defect
(**#648**): the `managed_domain` ensure keys the DDNS password by the ensure's
trigger value, which is the full FQDN, so a first registration under a
not-yet-managed domain stores the password under `www.example.org` rather than
`example.org`. `resolveDomain` then matches that key exactly, and the update goes
out as `host=@&domain=www.example.org`. It fails loudly and does not
self-correct — re-running re-fires the same ensure and writes the same wrong key.

Apex-first registration has hidden it to date. Every existing name on this fleet
(`auth.lunacycle.net`, `git.celilo.computer`) got its domain managed by an apex
registration first. Folded into this change at the operator's call: it is in the
path this decision widens.

---

## D4 — The first-deploy ACME failure: separate, and why (filed as #629)

#626's closing note: `peterbanka-org` registered its apex and requested a
certificate seconds later, while Let's Encrypt still held the domain's parked
record at a 1799s TTL. Every challenge validated against `1.2.23.4` and failed.
Caddy's backoff self-heals it, but the deploy reports a failure that looks real.

**J — separate issue, filed separately.** Same *family* (a public fact we cannot
see from inside), different mechanism and different fix: this one is nobody's
stale state but a third party's cache, and it is a timing problem, not an
authority problem. Nulling the ledger's `ip` does nothing for it; a public-vantage
check does not prevent it.

But it is a direct consumer of this change's primitive: the fix is "before
reconciling caddy for a hostname whose public record just changed, wait until an
off-fleet resolver returns the new value" — which is D2's probe, used as a gate
instead of an alarm. So it should land *after* this and reuse it, not alongside.

`setup-network.ts` already has the softening that keeps this from failing the
deploy outright (the converging-vs-wiring-failure split); the remaining defect is
that a *known-stale* record is treated as ordinary convergence when it is
predictable and waitable.

---

## D5 — Ledger attribution — DECIDED: keep every consumer, not the last one

**Decided with the operator, 2026-08-06.**

**F.** `recordDnsRegistration`'s upsert overwrites `consumerModuleId`. Recovering
the fleet with `run-hook caddy on_install` re-attributed `auth.lunacycle.net`,
`buildyourowninternet.dev`, `dj-incarnadine.org` and `peterbanka.org` — names
introduced by `authentik`, `byoi`, `dj-incarnadine-org` and `peterbanka-org` — to
`caddy`.

**Keep a set of consumers per FQDN**, rather than the cheaper "keep the first
consumer and stop overwriting". Two modules can legitimately want the same name,
so the set is the truthful model — but the deciding argument is correctness, not
tidiness:

**F.** Rows are deleted by FK cascade on `consumerModuleId`
(`schema.ts:607`, `onDelete: 'cascade'`). So the recorded consumer is not a label;
it decides when the row dies. Two failures follow from a single-valued column:

- **Right now, on this fleet**, removing `caddy` would cascade-delete nearly every
  DNS registration — including the ones `authentik` and the site modules still
  depend on — because the recovery made `caddy` the recorded consumer for most of
  them. The ledger would forget names that are still live and still served.
- **Keep-first has the mirror failure.** If module A introduces a name and module
  B later also needs it, removing A drops the row while B still depends on it.
  First-writer is no more correct than last-writer; both encode a single owner
  where there may be several.

A set fixes both: the row survives until its **last** consumer is removed, which
is also the only basis on which "can this record be deleted at the registrar?"
could ever be answered — the question the schema comment already flags as
unanswerable today.

Cost is a join table and touching the cascade, which is a slightly wider change
than not-overwriting a column. Worth it: the cheap option is wrong in a way that
loses data.

## D6 — What the test suite can and cannot see here

This one changed my view of the whole change, so it is written up rather than
assumed.

**F. The e2e recurrence gate for this exact bug already exists, and it is good.**
`modules/celilo-website/e2e/website-deploy-new-hostname.test.ts` stages 4–5
assert that a registration is published *without* a caller-supplied IP (ledger
reads `auto`, not a literal), then **move the firewall's WAN address**
(`100.100.0.150`), fire the real `refresh_registrations` hook the dispatcher
fires on `timer.tick.15m`, and assert the public record follows, that the repaired
answer is still a public address, and that the ledger stays `auto` — with a
comment explaining that a refresh which "helpfully" wrote the detected address
back would convert a self-healing row into the stale kind.

Its header already describes this defect in full, including a prior instance:
`git-ssh.git.celilo.computer` pinned to an address that answered nothing for 33
days, republished ~3,100 times, every one reported successful.

**So the fix shipped, the gate shipped, and the fleet went dark anyway nine days
later on five other names.** That is the most useful fact in this document.

**F. Why the gate could not catch it.** It proves the *forward* invariant: a row
created by the current code is `auto` and self-heals. The production failure was
in rows created by the *previous* code. e2e always starts from a fresh database,
so it can only ever contain rows the code under test wrote — it is structurally
incapable of holding a legacy row.

Generalised, and worth keeping:

> **A suite that always starts from an empty database cannot see a defect whose
> trigger is pre-existing state.** A gate that proves the forward path says
> nothing about the installed base. Those need different gates, and "we fixed it
> and added a test" is not evidence the fleet is clean.

This is why the migration (tasks §1.3) is the highest-value item in the change
and not the boring bit at the end. Everything else here is about making the next
instance visible; the migration is the only task that addresses the instances
already armed.

**F. The current unit test asserts the bug is correct behaviour.**
`modules/namecheap/scripts/refresh-registrations.test.ts:28` — *"re-sends every
registration with its stored ip"* — passes today and will keep passing. It is not
a bad test; it faithfully pins what the code was asked to do. Under D1 it has to
invert, and that inversion is the cheapest, sharpest signal in the change: if it
does not change, D1 did not land.

### Where each gate belongs (J)

| what breaks | gate | why there |
|---|---|---|
| refresh re-asserts a stored value | unit — invert `refresh-registrations.test.ts:28` | pure function over injected deps, no network |
| legacy rows survive the upgrade | **migration test against a fixture DB** | e2e cannot express "a row written by an older celilo" |
| a WAN move is not followed | e2e — already covered, stages 4–5 | needs the real topology; do not duplicate it |
| a served hostname's public record diverges | e2e — new, extends the same file | the rig models authoritative public DNS faithfully |
| the check's resolver is the fleet's own | unit | the original bug, one layer up — assert the resolver is not the fleet's |

**The one that needs an explicit carve-out.** An e2e proving the *legacy* case
must seed a ledger row in the shape an older celilo wrote — and "pre-seeding the
celilo DB" is a named prohibited cheat in CLAUDE.md. The prohibition is aimed at
using a seeded row to *skip deploying a provider module*, which hides
capability-discovery bugs. Here the seeded row **is the system under test**: it
represents an artifact of a previous version, which is exactly the state no
amount of deploying can produce. I think that is a legitimate distinction and not
a rationalisation, but it is the kind of argument that should be made in the open
rather than discovered in a diff — so it is flagged here, and the alternative
(migration test at the unit layer, no e2e for the legacy case) is a perfectly
respectable answer if you disagree.

**J. What I would not add.** A second e2e that moves the WAN address. Stage 5
already does it, at 180s, and duplicating it buys nothing. The new e2e coverage
should extend that file's existing stages rather than start a new topology.

## What I deliberately did not design

- **The internal split-horizon view.** It is correct and load-bearing (in-zone
  clients cannot route to the `natIp`). Nothing here should change it. The rule
  this change adds is about *what counts as evidence*, not about the view.
- **A second registrar provider.** Everything above is written against the
  `dns_registrar` contract rather than Namecheap, but I have not tried to prove
  the contract is right for a non-DDNS registrar. 3D is where that gets tested.
- **Anything on the live fleet.** The outage found during this work was reported,
  not touched; the operator fixed it with
  `celilo module run-hook caddy on_install`.
</content>
