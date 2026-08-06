## Context

`renderRuleset()` (`modules/iptables/scripts/ruleset-renderer.ts`) is a pure function: port-forwards + firewall state → the complete `iptables-restore` file. `converge()` writes that file and applies it atomically, replacing the entire table. Writing `rules.v4` *is* the reboot persistence.

That design is sound and worth keeping. Its consequence is absolute: **the renderer's output is the firewall.** There is no residue, no merge with what was there. An omission is a deletion.

This was harmless while the firewall ran with a permissive policy, because the rules that mattered were either present-and-redundant or absent-and-unnoticed. Rendering a default-DROP posture changed that overnight: every rule the fleet depends on must now be produced by the renderer, and the ones that were historically implicit weren't.

The incident: `module deploy caddy` → `exposeService` → converge → a table containing only caddy's forwards, the coarse zone matrix, and `MASQUERADE -o wg1`. Missing: egress SNAT for the zones, any rule for the management network, and another module's DNS ingress. Every zone lost internet; the control plane lost its zones; DNS died; caddy's `on_install` then failed at `registerHost` and aborted before writing the real Caddyfile, leaving it on a `:80` bootstrap config and taking every fronted service down with it.

Note where the failure *appeared*: a DDNS timeout inside an unrelated module's install hook. Nothing pointed at the firewall.

**A validation step already exists, and it is why this shipped.** `applyRenderedConfig` runs `iptables-restore --test` before applying, and rolls back on failure. But `--test` checks **syntax**. The ruleset that took the fleet offline was perfectly well-formed — it simply did not say what it needed to say. Nothing failed, so nothing rolled back. What is missing is not validation but *semantic* validation: the rendered set parses, and it is still wrong. The checks below are the semantic counterpart to the syntactic one already in the pipeline.

**A preview affordance already exists too.** `converge()` honours `config.dryRun`, logging the complete rendered ruleset instead of applying it. Rendering a dry run before the caddy deploy would have shown the absent `POSTROUTING` line in plain text. That is an operational gap as much as a code one — see D5.

**The converge opens a window in which the fleet has no egress, and hooks run inside it.** Confirmed live: re-running `caddy on_install` converged 4 port-forwards and the *very next step in the same hook* — `dns_registrar.registerHost` — failed with "Unable to connect." A rule-keeper re-asserting the missing rules on a 1s interval could not close the gap; only a tight (~20ms) loop could. This matters for scoping: an external watchdog is not a fix, because the gap is bounded by how fast the next hook step runs, not by how fast a keeper polls. Only rendering the rules correctly in the first place removes the window.

## Goals / Non-Goals

**Goals:**

- Render egress translation wherever egress is permitted, including the downstream (no external edge) topology.
- Make a converge unable to silently remove rules it did not author.
- Make a converge unable to strand the control plane.
- Fail at the firewall, legibly, instead of downstream and unrecognisably.

**Non-Goals:**

- Deriving control-plane trust. `recognize-management-network` owns that; this change assumes it and guards its absence.
- Abandoning whole-table rendering for incremental rules. The atomic replace is the right model; it needs a safety interlock, not a redesign.
- Hardening the firewall host's own INPUT chain — out of scope, as today.
- A general firewall policy language. The zone-tier matrix stays as is.

## Decisions

### D1: Egress translation keys on the egress interface, not the external edge

Render SNAT for the zone subnets out `egressIface` whenever egress is permitted, whether or not `externalIface` is set.

The current condition is `if (state.externalIface)`, with the comment *"Absent when there's no external interface (upstream does it)."* The upstream only "does it" if it can route back to the zone subnets. A consumer ISP router — the common home-lab upstream — cannot: it NATs its own LAN and knows nothing of `10.0.0.0/8`. So the downstream firewall must translate.

**Alternative considered:** require the operator to add static routes on the upstream for each zone. Rejected — it makes correctness depend on configuration outside celilo's control, on a device celilo does not manage, and fails silently when absent. Exactly today's failure.

**Scoped to the zone subnets** (`-s <zone>`) rather than blanket-masquerading the egress interface, so LAN-to-LAN traffic is untouched.

### D2: The diff is the safety property, not the completeness list

Rather than enumerating "rules that must always exist" — a list that would have been incomplete in the same way the renderer was — compare the rendered set against the live set and refuse removals that no registry change explains.

This generalises. It catches the *next* implicit rule nobody has thought of, including ones added by hand during an incident. An enumeration only catches what we already know we forgot.

**Alternative considered:** a fixed list of mandatory rules. Rejected as the same class of error one level up. It also cannot know about legitimate site-specific rules.

**Alternative considered:** make the converge additive (never remove). Rejected — it forfeits the atomic-replace property that makes the registry authoritative, and re-introduces the drift the converge model exists to eliminate.

### D3: Control-plane reachability is checked pre-apply, not asserted post-hoc

The check runs against the *rendered* set before it is applied, because after applying a ruleset that severs the control plane, celilo cannot reach the firewall to correct it. Recovery today required an out-of-band VPN and hand-written rules.

This is deliberately a property of the rendered text, not a live probe: a probe would pass right up until the moment the new rules take effect.

### D4: Refuse by default; override explicitly and on the record

A refusing converge blocks a deploy, which is disruptive. It is far less disruptive than an applied one that takes the fleet offline — the failure is loud, immediate, at the right layer, and leaves the working ruleset in place.

The override exists because there are legitimate reasons to remove unattributable rules (decommissioning, cleaning up manual cruft), and it records what it removed.

### D5: Preview before converging on a live fleet

`config.dryRun` renders the full ruleset without applying it. This costs nothing and would have caught the outage before it happened: the missing `POSTROUTING` translation is visible in the rendered text.

Make it the expected practice for a live fleet — any deploy of a service that exposes a port converges the firewall, so "I am only deploying caddy" is never only deploying caddy. This belongs in `/celilo-deploy`'s flow, not only in this module's code, and is cheap enough that there is no reason to skip it.

The render-time checks in D2/D3 should therefore run in dry-run mode as well: a preview that reports "this would strand the control plane" is worth more than one that only prints rules the operator must read correctly.

## Risks / Trade-offs

- **A refusing converge blocks deploys.** → That is the point; the alternative is an outage. The message names the rules so the operator can register or override them.
- **Diffing live iptables state is fiddly** — ordering, counters, and normalisation all differ between `iptables-save` and rendered text. → Compare normalised rule specs, not raw lines. The renderer already builds rules through `buildDnatArgs`/`buildForwardArgs`, so both sides can be produced in one canonical form.
- **Hand-added rules now block converges** where they were previously silently erased. → Correct behaviour, and it surfaces exactly the drift that ought to be visible. It may generate noise on first adoption; the override is one flag.
- **Scoping SNAT to zone subnets could miss a zone** that exists but is absent from `zoneTiers`. → The egress-without-translation check in the spec catches that case rather than shipping a silent hole.
- **This change ships through the same converge it is fixing.** → The first deploy after it lands still applies a ruleset rendered by the *old* code on the box; sequencing matters and belongs in the tasks.

## Migration Plan

The fleet currently runs on hand-restored rules that any converge will erase. So:

1. Land and publish the iptables module; `module update` on celilo-mgr.
2. Deploy `iptables` first — its own converge is the one that renders the corrected set.
3. Verify by real signal from a zone box (egress resolves and connects) and from the control plane (SSH to a box in each managed zone) *before* deploying anything else.
4. Then the backlog: `technitium` (re-registers its DNS ingress and backfills internal records), then `caddy`'s `on_install` (writes the real Caddyfile).

Rollback is the previous module version; the converge is atomic per apply.

### D6: Diff against the persisted set, and keep the previous render to do it

**The diff basis is `rules.v4`**, not the live kernel table.

`applyRenderedConfig` already writes `<path>.celilo-bak` before every apply and `rm -f`s it on success. Keeping that file instead of deleting it — as `<path>.celilo-prev` — yields a durable *previous rendered set* for free, and turns attributability into exact set algebra rather than a heuristic:

- `removals = live \ rendered_new`
- `attributable = removals ∩ rendered_prev` — celilo authored the rule and no longer does; the registry change is the explanation
- `unattributable = removals \ rendered_prev` — present but never ours

The incident's hand-added SNAT falls in the third set, which is the behaviour we want, with no inference required.

**The trade-off, stated rather than papered over:** this cannot protect a rule that exists *only* in the live table. That is exactly what happened here — a hand-added `MASQUERADE` vanished when a reload reverted `rules.v4`. Accepted deliberately: an unpersisted rule is already lost at the next reboot, and celilo should not claim to guard state it never wrote. Documentation must not overclaim the diff's reach.

**Live-vs-rendered drift is still reported**, as a warning, not as an input to the block/apply decision. One extra read; keeps the refusal logic single-sourced on the persisted set.

**Bootstrap:** the first converge after this lands has no `rendered_prev`, so every live rule is unattributable and it refuses. That is the right instinct and the wrong ergonomics — it needs an explicit one-time adopt that records the current set as the baseline.

### D7: Translate every network behind the firewall, not only the data-plane tiers

Added during operator review of the D1 implementation, which translated only
`zoneTiers` (dmz/app/secure) and left two production networks untranslated.

**The reasoning that was wrong.** D1 framed the missing translation as an
*internet egress* problem, so scoping it to the tiers looked complete: those are
the zones that host services which talk to the internet. The admin VPN
(`10.255.255.0/24`) and celilo's control plane (`10.0.120.0/24`) were dismissed
as split-tunnel or internet-less, therefore unaffected.

**Why that is false.** On a downstream firewall the egress interface *is* the LAN
leg — the firewall's default route points at the ISP router sitting on the same
semi-trusted LAN. So one `-o <egress>` rule governs two destinations at once:
the internet, and every host on that LAN. A network that is not translated is
therefore not merely internet-less; it cannot be **answered by a LAN host**. It
can send — the packet arrives fine — and the reply goes to that host's own
default gateway, the ISP router, which has no route to 10-space and drops it.

Reaching the LAN at all is enough to need translation. Internet access is not the
criterion, and using it as one is what produced the gap.

**The set.** `subnetsNeedingTranslation(state)` = tiers ∪ control plane ∪
registered trusted sources, **minus** `lanSubnet` (the network the egress
interface sits on). The exclusion is what keeps D1's promise that LAN-to-LAN
traffic is untouched: a LAN host is already routable from the LAN, so translating
it would rewrite that traffic for nothing.

Inter-zone traffic stays untranslated for free, because it exits a *zone*
interface rather than the egress one and `-o <egress>` never matches it. The
zone-resident resolver still sees each client's real source zone (ISS-0156).

`checkRenderedSet` is deliberately fed the *same* function rather than its own
copy of the policy, so the renderer and the check cannot drift into disagreeing
about what "complete" means.

**Where each network comes from — and the sequencing trap.** The tiers come from
`network.<zone>.subnet`, the control plane from where `celilo-mgmt` is deployed.
The admin VPN comes from **neither**: `network.external.subnet` is not set on the
production fleet, and the subnet reaches celilo only when the `wireguard` module
registers it as a trusted source.

That module is not yet deployed — its cutover is blocked on this change. So on
today's fleet this renders **no** translation for `10.255.255.0/24`, and the
completeness check does not report it, because the registry has never been told
it exists. The VPN's reach is currently held up by the hand-added rules that
`fw-keeper.sh` re-asserts.

This is a rollout ordering constraint, not a code gap, and it cuts both ways:
converging this firewall before wireguard registers the VPN subnet removes the
hand-added rules and takes the VPN's LAN reach with them. See tasks 7.5/7.6.

**Alternative considered:** derive the VPN subnet from the iptables module's own
`zone_ip_external` (`10.255.255.1`). Rejected — that is a host address, so a
subnet would have to be *guessed* from it, and a firewall is the last place to
infer a mask. The operator can set `network.external.subnet` explicitly, or
deploy `wireguard`; both are declarations rather than inferences.

**Open:** whether the loader should read `network.external.subnet` (and any other
non-tier `NetworkZone`) into the translated set, so an operator can declare the
VPN without deploying a module. Cheap to add; deferred because nothing needs it
until the wireguard cutover, and the answer should be decided with the operator
rather than assumed here.

## Why `iptables-restore --test` could not have caught this

Worth stating explicitly, because "there was already a validation step" is the
natural objection to D2/D3, and the answer is not that the step was skipped.

`applyRenderedConfig` does not *author* the ruleset — it transports one: write →
validate → apply → roll back on failure. The renderer authors it. So the question
is what the validate step is capable of noticing.

`iptables-restore --test` parses the file and answers **"would this load?"** —
are the chains declared, the matches and targets real, the syntax well-formed. It
cannot answer "is this the ruleset you meant", because nothing tells it what this
fleet needs.

The ruleset that took the fleet down was, line for line, valid:

```
*nat
:PREROUTING ACCEPT [0:0]
:POSTROUTING ACCEPT [0:0]
COMMIT                          ← an empty POSTROUTING chain. Perfectly legal.
*filter
:FORWARD DROP [0:0]
-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT
-A FORWARD -o vlan192 -j ACCEPT
…
COMMIT
```

The defect is an **absence**, and an absent rule is not a syntax error. Plenty of
correct firewalls have an empty POSTROUTING chain. `--test` returned 0, so the
apply ran, so the rollback path — which only fires on a non-zero exit — never
had a reason to.

And the apply is atomic and total: `iptables-restore` replaces the entire table
in one transaction. The previous table held the translation; the new one did not.
Nothing was "removed" in a way anything could object to; the new table simply
never contained it. Established flows survive briefly on their existing conntrack
NAT bindings, which is why the failure can look like a delay rather than a cliff.

This is the whole argument for a *semantic* check: the pipeline had a validator,
it passed, and the fleet went down anyway.

## Open Questions

- Should the loader read `network.external.subnet` (and other non-tier
  `NetworkZone`s) into the translated set, so an operator can declare the admin
  VPN without deploying `wireguard`? See D7. Not blocking.

(Resolved: diff basis → D6; attributability → exact via the retained previous
render; translated set → D7.)
