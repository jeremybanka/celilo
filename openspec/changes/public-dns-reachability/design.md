# Design — public DNS reachability

Five decisions. Each lists the options I could defend, what each costs, and where
I am guessing rather than reporting. The operator is designing this in parallel;
this is meant to be argued with, not adopted.

Findings are marked **F** (verified against the code or the live fleet) and
judgment calls **J** (my opinion, and you may hold the opposite reasonably).

---

## D1 — What value does the refresh re-assert?

**F.** Today: the ledger's stored `ip` when non-null, source-IP detection when
null. The stored value is written once at register time and never re-derived, so
a row is only as correct as the moment it was created.

**F.** A pin is sometimes right. `npm-cache-node/scripts/setup.ts:167` calls
`registerHost({ fqdn, ip: publicIp })` for a node that lives in the `external`
zone and is *not* behind the fleet's firewall. Source-IP detection would publish
the fleet's egress address for that name, which is wrong. So "always omit `ip`"
is not a safe blanket rule — it trades this outage for a different one.

**F.** The asymmetry that decides this: a wrongly-`auto` row self-corrects on the
next tick (the source IP is re-observed every time). A wrongly-pinned row is
wrong forever, and gets re-asserted with increasing confidence. The failure modes
are not the same size.

### Option 1A — refresh always omits `ip`

Delete the field's use in the refresh; ledger `ip` becomes display-only.

- **For**: one-line diff, no schema change, no migration, the outage cannot recur
  in this shape.
- **Against**: breaks `npm-cache-node` and anything like it, silently, the first
  time the refresh runs. That is the same class of defect pointed the other way.
- **Verdict**: only viable if you also decide that a `dns_registrar` record is
  *always* about the fleet's own ingress. That is a real position — see 1E — but
  it needs saying out loud, not slipping in via a one-line diff.

### Option 1B — pinning becomes explicit in the contract

`registerHost({ fqdn, ip })` keeps working, but the ledger records *why* the
value is there: `ip_source: 'auto' | 'pinned'`. The refresh re-asserts a `pinned`
row's value and source-detects an `auto` row. Migration sets every existing row
to `auto` (below).

- **For**: preserves both legitimate cases; the distinction is already latent in
  the data (null vs non-null), this just names it and makes it survive.
- **Against**: does not actually fix anything by itself. A pinned row is still a
  stored copy that can go stale — `npm-cache-node`'s VPS address included. It
  makes the current bug impossible while leaving the bug's *shape* available.
- **Verdict (J)**: honest minimum. Pairs well with D2, which catches the residue.

### Option 1C — the ledger stores a derivation, not a value

A row records *how to obtain* the address at assert time:
`{ source: 'request-source-ip' }` or `{ source: 'system', systemId }`. The refresh
re-derives every tick.

- **For**: this is the actual principle — #464/#466's insight was "don't store
  what you can observe", and this generalises it to the pinned case instead of
  carving an exception for it. Nothing can go stale because nothing is stored.
- **Against**: the most work by a distance. Needs a derivation vocabulary, a
  resolver for it, a schema change, and every pinning caller updated. For one
  known pinning caller.
- **Verdict (J)**: right answer, wrong size for the fleet as it stands today.
  I would write it down as the direction and land 1B, unless a second pinning
  consumer shows up — at two, 1C is cheaper than the exceptions.

### Option 1D — leave the write path, fix only the detection (D2)

- **Against**: detection without cure means every ISP change pages a human who
  then runs `run-hook caddy on_install` by hand. The fleet just demonstrated it
  can self-heal automatically; this option declines that.
- **Verdict**: rejected. Listed because it is the tempting cheap one.

### Option 1E — a `dns_registrar` record is, by definition, about fleet ingress

Declare the narrow contract: this capability publishes *the fleet's* public
address. A node that owns its own address publishes it by another route (its own
provider, or a distinct capability).

- **For**: makes 1A correct rather than merely convenient, and it is arguably the
  honest reading of the existing spec requirement "the IP registered SHALL be the
  externally-reachable ingress address … never an internal target IP".
- **Against**: `npm-cache-node` becomes non-conforming and needs somewhere else
  to go. Also forecloses multi-ingress fleets (two firewalls, two egress paths)
  which is not today's fleet but is not exotic.
- **Verdict (J)**: the cleanest story if you are willing to move
  `npm-cache-node`. I lean 1B over this only because 1E's cost lands on a working
  module for a benefit that D2 also provides.

### The migration (in every option)

**F.** Any surviving pre-#464 row with a non-null `ip` fires on the next ISP
change. There is no way to tell retroactively whether a stored value was a
deliberate pin or an artifact of the old caller, because the intent was never
recorded — which is D1's whole point.

Given the asymmetry above, the only defensible migration is **null every existing
`ip`** and let the next assert re-establish a pin if the consumer still asks for
one. A wrongly-cleared pin is wrong for at most one deploy cycle and is visible;
a preserved wrong pin is invisible and permanent.

**J**: this should run as a schema migration, not as advice in a release note.
The fleet that most needs it is the one whose pinned rows belong to a module
nobody is redeploying — precisely the fleet where "just redeploy" never happens.

---

## D2 — Where does the evidence of public reachability come from?

**F.** Nothing in the fleet currently produces any. Enumerated:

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

### Option 2A — verify inside `refresh_registrations`

The refresh already runs every 15 minutes, already holds the FQDN list, and
already gets ground truth back for free: Namecheap's DDNS response carries
`<IP>` — the address it actually published — which `sendDdnsUpdate` returns and
`refreshRegistrations` logs and discards (`refresh-registrations.ts:74`).

- **For**: no new machinery, no new dependency, no stored IP (the value is
  re-derived every tick, so #464/#466 stand). The fleet's current public address
  is *already arriving in this function*.
- **Against, and it is fatal on its own**: comparing what you published against
  what you asked to publish is self-agreement. For `www.lunacycle.net` the
  registrar would have answered `71.36.112.98` and the check would have passed.
  It needs an independent expectation — the source-detected answer from an `auto`
  row, or a resolver query.
- **Against**: per-provider module code, duplicated by the next registrar.
- **Verdict (J)**: valuable as an *input* (the DDNS response is the cheapest
  source of "what address does the outside world see us as"), not as the check.

### Option 2B — a `public_dns` audit category + builtin monitor  ← my lean

A framework check in the existing shape (`probeMachines` → `auditMachinesReachable`
→ `SCHEDULABLE_BUILTIN_CHECKS` → monitor → alert → escalation). It resolves every
ledger FQDN against an **off-fleet resolver** (1.1.1.1 / 8.8.8.8, configurable)
and compares to the address the fleet is currently reachable at.

- **For**: one implementation for all providers and all modules; inherits alert
  suppression, escalation policy and `celilo alerts` for free; sits next to the
  checks an operator already reads; a pure `audit*(findings)` function over an
  injected probe, so it unit-tests without a network.
- **For**: it is the recurrence gate #626 asks for, and it catches *every* shape
  of this defect — frozen pins, a registrar that returns OK and does nothing, a
  record deleted at the registrar, an unclaimed `www` — rather than the one shape
  we just found.
- **Against**: needs an expectation to compare against (see below), and DNS
  resolution from celilo-mgr must be forced to an external resolver explicitly —
  the same trap that produced the bug, one layer up. That must be a *stated
  requirement*, not a code comment.
- **Against**: does not prove reachability, only correct resolution. A correct A
  record with broken DNAT still reads green.

**Where the expectation comes from**, three candidates, no strong opinion (J):
1. the DDNS response `<IP>` from any `auto` row's last assert — free, always
   fresh, no external dependency, but registrar-specific;
2. an echo service (`ifconfig.me` and friends) — trivially portable, adds a
   third-party dependency whose outage must be *undetermined*, not *pass*;
3. consensus: all `auto` rows agree with each other, and any row disagreeing with
   the majority is the finding — needs no external truth at all, and degrades
   gracefully to "we cannot tell" when there is only one row.

(3) is the one I would try first. It needs nothing outside the ledger, and the
failure it detects is exactly "some records disagree with the rest", which is
what every instance of this bug looks like.

### Option 2C — an off-fleet HTTP prober

A probe running outside the fleet (a small module on a VPS in the `external`
zone, or a hosted checker) that fetches `https://<fqdn>/` for every served
hostname and reports back.

- **For**: the only option that validates the whole chain — DNS *and* DNAT *and*
  TLS *and* caddy. It is the signal that would have said "the apt repo is dark"
  in one line.
- **Against**: real infrastructure to own, and a probe living outside the fleet
  needs its own reachability story (how does it report back, and what watches the
  watcher). `celilo-website`'s isitup.org check is the cheap version of this and
  its failure mode is instructive.
- **Verdict (J)**: the right eventual answer, and too much to bundle here. 2B
  first; 2C when there is a reason to own an `external`-zone box anyway.

### Option 2D — make undetermined evidence expire (do this regardless)

Independent of the above: an external check that returns *undetermined* records
that, and N consecutive undetermined results become a finding.

- **For**: small, closes the specific hole demonstrated live, and preserves the
  anti-noise reasoning that created it (one prober blip is still silent).
- **Verdict (J)**: do it whatever else you pick. It is the difference between
  "we were not told" and "we could not have been told".

---

## D3 — Does owning an apex mean owning `www`?

**F.** The constraint that shapes this: Namecheap's DDNS API cannot *create* a
record. `register-host.ts` handles the case explicitly, and its remediation is
four manual steps in the Namecheap UI. So `www` cannot be claimed by celilo on a
parked domain, no matter what the design says, until either a human adds an A
record or celilo grows registrar-API support.

That reorders the options: the interesting question is not "should we claim it"
but "what do we do about the fact that we currently cannot".

### Option 3A — apex implies `www`, claimed automatically

- **Against**: fails loudly on all four parked domains today. It converts a
  silent gap into a broken deploy, which is not obviously an improvement for the
  operator who just wanted their site up.
- **Viable only** on top of 3D.

### Option 3B — detect and report  ← cheapest honest answer

The `public_dns` check of D2 already enumerates served hostnames. For every apex
the fleet serves, it also resolves `www.<apex>` and reports one of: owned by this
fleet / points elsewhere / does not exist — with the exact remediation.

- **For**: no new deploy failure modes, no manifest surface, and it makes the
  silence visible, which is what #626's acceptance criterion actually asks for
  ("a decision, recorded — either is fine; silence is not").
- **Against**: reports rather than fixes. Four domains stay parked until someone
  acts.

### Option 3C — the module answers once, via the interview

An apex-owning site module answers a `claim_www` question at deploy time
(event-bus interview per CLAUDE.md, never a stdin prompt). "Yes" registers and
serves a redirect; "no" is recorded as a deliberate disclaim and never asked
again.

- **For**: literally satisfies "a decision, recorded". The answer lives with the
  module that owns the domain, which is where the knowledge is.
- **Against**: a question per site module, and "yes" still fails on a parked
  domain without 3D — so the interview has to be able to answer "yes, once you
  add the record", which is an awkward thing for an interview to say.
- **J**: good in combination with 3B (detect → ask → record), poor alone.

### Option 3D — registrar API support, beyond DDNS

Namecheap has a full API (API key + IP allowlist). It would let celilo create the
`www` record rather than instructing a human to.

- **For**: unblocks 3A properly, and separately fixes a known hole — the schema
  comment on `dns_registrations` notes records are never deleted on teardown
  because "Namecheap DDNS has no delete API". Same missing capability, two
  symptoms.
- **Against**: a new credential class, a new failure surface, and a much larger
  provider contract. Its own change.
- **J**: worth filing as its own proposal regardless of what happens here.

**My lean (J)**: 3B now, 3C when a site module next changes anyway, 3D as a
separate proposal. Auto-claiming without 3D is a trap.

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

## D5 — Ledger attribution (small, adjacent, cheap here)

**F.** `recordDnsRegistration`'s upsert overwrites `consumerModuleId`. Recovering
the fleet with `run-hook caddy on_install` re-attributed `auth.lunacycle.net`,
`buildyourowninternet.dev`, `dj-incarnadine.org` and `peterbanka.org` — names
introduced by `authentik`, `byoi`, `dj-incarnadine-org` and `peterbanka-org` — to
`caddy`.

Harmless for resolution. Not harmless for the ledger's only job, which is to
record who asked for what: after a recovery, it no longer does. And it is the
kind of thing that quietly makes a future "which module still needs this record?"
question unanswerable — including, eventually, "can this record be deleted".

**Options (J)**: keep the first consumer and don't overwrite; or keep a set of
consumers per FQDN, which is more truthful (two modules can legitimately want the
same name) and is a wider change. Either is a few lines while this change is in
that table anyway; both are strictly better than the current overwrite.

---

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
