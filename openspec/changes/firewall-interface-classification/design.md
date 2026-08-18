# Design

Each section states the problem first, then the decision.

## Amendments — 2026-08-13

Sections D1, D2 and D5 below were **rewritten** during implementation of §4,
after the operator reviewed them. The original text is in git history; this
records what changed and why, because several of the original arguments are now
reversed and a reader should not have to guess which version they are holding.

1. **The `acknowledged` role is deleted.** It could not do what it claimed. The
   converge renders the COMPLETE ruleset, so "leave this interface alone" is not
   an expressible state: an acknowledged interface gets no FORWARD rules and no
   INPUT rules, and `renderRuleset` leaves `:INPUT ACCEPT` — so every service on
   the firewall host stays reachable from that segment. It was a hole with a
   reason string attached, listed in `celilo audit` so that it looked handled.
   If an interface should be left alone, declare a zone for it; that is the only
   form in which celilo can render coherent policy for it.

2. **Carrier-grade NAT is an ERROR, not a fallback.** D2 originally had celilo
   silently delegate upstream on a carrier address. That is a guess presented as
   a policy. celilo does not know how to behave on a carrier interface and is not
   running a carrier; the honest response is to refuse.

3. **Enforcement is decided by WHEN the interface appears, not by a toggle.**
   `report`/`enforce` is deleted. Onboarding a firewall with an interface celilo
   cannot attribute is ignorance and must ERROR. The same interface appearing
   *after* a known-good baseline is a change nobody declared, and is treated as
   the threat it is.

4. **New invariant (D11):** the interface carrying the default route must be
   `internal` or `external`.

5. **New concept (D12):** the interface baseline, persisted in the firewall
   module's config.

## D1. One classifier, asking one question at a time

**Problem.** celilo has two functions that classify a firewall's interfaces and
they disagree, because one word — `external` — answers two different questions.
`machine add` asks "which zone is this in?" and answers `external` when the
answer is *none*. The `iptables` module asks "which one faces the internet?" and
answers by skipping RFC1918. Neither is wrong for its own question; both are
wrong for the other's. And the honest answer to the first — *unaccounted for* —
has no spelling at all, even though `NetworkInterface.zone` is already typed
`NetworkZone | 'unknown'` and nothing can produce `'unknown'`.

**Decision.** Two separate things, neither called `external`.

**A predicate about the address alone**, no celilo state:

```
isPubliclyRoutable(ip): boolean
```

False for RFC 1918 (`10/8`, `172.16/12`, `192.168/16`), RFC 6598 carrier-grade
NAT (`100.64.0.0/10`), loopback, link-local, multicast, and the reserved ranges.
True for everything else that parses as IPv4. The RFC 5737 documentation ranges
(`192.0.2/24`, `198.51.100/24`, `203.0.113/24`) are deliberately **true**: they
are globally-routable-shaped unicast that happens to be unallocated, which is why
they are the right choice for a simulator (D7).

**A role for each interface**, given celilo's declarations:

```
INTERFACE_ROLE = 'zone' | 'external' | 'alien'
```

Resolved in that order, first match wins:

1. **`zone`** — the address is inside `network.<z>.subnet` for a zone in this
   firewall's declared `zones`. The normal case for every leg of a segmenting
   firewall.
2. **`external`** — `isPubliclyRoutable` is true and no declared zone claimed it.
3. **`alien`** — everything else. Unaccounted for.

**`external` is a residual, never a subnet match.** There is no
`network.external.subnet` and there must not be one: `external` is not a segment
celilo manages, it is whatever the ISP handed you. An interface is `external`
when its address is routable and no operator-defined zone has claimed it. A
firewall holding **more than one** `external` interface with no designation is a
blocking finding, not a guess (§7).

**There is no `acknowledged` role.** An earlier draft had one, as an escape hatch
meaning "leave this interface alone" — set by the operator, or by celilo for
interfaces it depends on. It is deleted, for a reason worth stating so it is not
reinvented: **the converge renders the complete ruleset, so "leave alone" is not
a state the firewall can be in.** An acknowledged interface receives no FORWARD
rules and no INPUT rules, and `renderRuleset` leaves the INPUT chain policy at
ACCEPT — so it is not protected, it is exposed, and it is listed in `celilo
audit` in a way that reads as handled. If celilo should leave an interface alone,
the operator declares a zone for it. If it cannot be described as a zone, celilo
cannot render coherent policy for it, and that is an error rather than a
checkbox.

The interfaces the old self-acknowledgement existed to protect are covered by
D11 instead: the default-route interface must be `internal` or `external`, so it
is in a declared zone by definition and can never classify `alien`.

## D2. A carrier-grade NAT address is an error, not a fallback

**Problem.** `isInternalIp` treats carrier-grade NAT (`100.64.0.0/10`) as public
— documented as deliberate, because the e2e simulator used `100.100.0.100` as its
internet edge. Production behaviour was bent to fit a test fixture. So a firewall
holding a CGNAT address reports it as the WAN edge, `exposeService` returns it as
`externalIp`, `registerHost` publishes it, and public DNS now points at an
address in the carrier's shared space. Every in-fleet check stays green, because
split-horizon DNS answers the internal view. That is celilo#626's shape exactly.

**What CGNAT actually means here.** Not "nobody can arrive" — inbound works fine,
the carrier NATs it like any other NAT. It means: **this interface cannot tell
you your real external address.** The address on it is the carrier's, shared with
other subscribers, and it is not what the internet sees when you connect out.

**Decision (amended).** `isPubliclyRoutable` returns false for RFC 6598, so a
carrier address can never be selected as the external edge. An interface holding
one produces a **blocking converge finding** naming the interface and the
address. celilo refuses to proceed.

The earlier version of this section had celilo fall back to upstream delegation
instead. That is rejected: it is a guess dressed as a policy. celilo does not
know what a carrier interface is for, whether to NAT on it, or what reach it
should have. We are not running a carrier. Refusing is the only honest response,
and it cannot sever an uplink as a side effect the way disabling would.

**Where this should ever arise: nowhere, in a real deployment.** Only ISP
equipment holds a carrier address. In celilo's topology that boundary is
`greenwave`, which never hands its carrier side to the `iptables` firewall. The
simulator manufactured the situation by giving fw-main an ISP's interface — that
is the cardinal sin, and D7 fixes it. The predicate and the finding are the guard
for if it ever happens anyway; no further machinery is justified for a case that
should not occur. If a carrier ever adopts celilo, they can revisit this.

## D3. The firewall is the only authority on its own interfaces

**Problem.** A module can create an interface on the firewall host — `wireguard` creates `wg0`. Nothing declares that interface, so it classifies alien and the next converge shuts down the operator's tunnel.

The obvious fix is to let the module register the interface it owns, mirroring `registerTrustedSource`. That is wrong, and it took the operator to see why: it lets any module hand celilo an allow-list entry for any interface name. A module nobody audited could register `eth3` and celilo would take its word.

**Decision.** A module may *create* an interface. Only the firewall decides what it is **for**.

The module declares the **network**, not the device: `wireguard`'s `on_install` already does `applySystemConfig(['network.control-plane-vpn.subnet=' + config.client_subnet])`. The firewall then re-scans its interfaces and classifies `wg0` by the same subnet containment it uses for every other leg — the address is in the control-plane-VPN network, so the interface is that zone's leg. No registration, no store, no capability method, no special role. One mechanism for every interface on the box.

The subnet is declared rather than hardcoded because pinning a literal address to a zone role is exactly what celilo forbids elsewhere, and because a site could already be using that range. `client_subnet` is required module config today, so nothing new is being asked of the operator.

**One ordering rule, and it is load-bearing.** `on_install` currently brings the interface up (around line 126) and declares the subnet afterwards (line 149). Between those, `wg0` exists and is undeclared — a converge firing in that window calls it alien. **Declare the network before creating the interface.** A one-line move in the module, with a test asserting the order, rather than a grace period that would weaken classification everywhere to paper over one module's sequencing.

## D4. Classification is recomputed; declarations and authorization are persisted

**Problem.** A stored classification goes stale; a recomputed one can change under you. Which failure do you want?

**Decision.** Neither, because they are different kinds of thing.

**Recomputed every converge:** the classification. It is derived from declarations plus the live interface table, and both move — declare a zone, deploy a module, add a NIC. A persisted classification is a cached copy of a fact and is wrong the moment either input changes. celilo already made this call twice for the same reason: `egressIp` is read off the box rather than configured, because "a configured copy of a fact is a copy that can be wrong", and `frontedSubnets` is derived from `NETWORK_ZONES` rather than a hand-maintained list, after four separate copies of that list drifted.

**Persisted:** statements of intent only.

| persisted | where | kind |
|---|---|---|
| the firewall's `zones` list and `zone.<z>.ip` | module config | operator declaration |
| `network.<z>.subnet` | system config | operator declaration |
| the interface baseline (D12) | firewall module config | operator declaration — "this box is fully understood" |

"Recomputed can flip under you" is a real risk, and persisting does not fix it — it only delays the flip and hides the cause. It is handled by the onboarding/baseline split (D5) and by alerting on every disable. A flip is either a change in declarations, which is an operator act, or a change on the box, which is precisely the thing worth catching.

## D5. What celilo does about an alien interface depends on WHEN it appeared

**Problem.** Disabling an interface can sever the operator's only path to the
box, and a converge fires unattended — from timers, from the registry-poll CD,
from any module deploy. An irreversible action driven by an automated loop needs
a stated answer, not a default. But refusing forever is not the answer either: an
unannounced segment on a firewall celilo already manages is a security event, and
declining to act on it is its own failure.

**Decision (amended).** The `report` / `enforce` toggle is deleted. The response
is decided by what celilo *knows*, which differs sharply in two situations.

**Onboarding — no baseline exists. ERROR.** celilo has never converged this
firewall. An interface it cannot attribute means "I do not understand this
device" — ignorance, not evidence of anything wrong. Acting on ignorance by
shutting down interfaces on a box you have just met is how you brick someone's
router on first contact. The converge refuses, names every unaccounted interface
by name and address, and changes nothing. The operator declares a zone for each,
or removes them. Nothing is applied to the box until every interface is
accounted for — which is also what makes the baseline trustworthy (D12).

**After a baseline — a NEW unaccounted interface. ALIEN, and disabled.** celilo
converged this firewall successfully before, with every interface understood. An
interface that was not in that baseline is not a puzzle; it is a change to a
known-good state that nobody declared. Once celilo manages a firewall, an
unannounced segment is the threat model. It is disabled per D6 — rules first,
then link — and every disable emits a bus event and an alert, so an unattended
converge's action is visible after the fact rather than discovered.

**An honest limit, stated so nobody mistakes this for a lock.** If someone can
add an interface to your firewall, they typically have root, and root can bring
the link back up. The shutdown is not a containment guarantee. It is a loud,
automatic, timestamped reaction that closes the window on the non-root cases — a
rogue VLAN from a misconfigured switch, an unexpected DHCP lease — and makes the
root case impossible to miss.

**This makes declare-before-create mandatory rather than advisory.** D3's
ordering rule for `wireguard` stops being tidiness: on a firewall with a
baseline, an interface created before its network is declared is indistinguishable
from an intruder's, and celilo will shut the module's own tunnel down. The same
applies to an operator adding a NIC — declare the zone, then wire it.

## D6. Disable means DROP rules plus link-down, in that order

**Problem.** "Shut it off" collapses two different actions. Refusing to *forward* on an interface is reversible and expressible in the rendered ruleset, but it protects against the wrong thing: `FORWARD` never sees traffic addressed to the firewall itself, and `renderRuleset` leaves `:INPUT ACCEPT`. An interface that is up but not forwarding still terminates connections to every service on the firewall host. If a segment is untrusted, holding an address on it *is* the exposure.

**Decision.** Both, layered, because they persist differently.

1. **Rendered into the ruleset** — `-A INPUT -i <alien> -j DROP`, `-A FORWARD -i <alien> -j DROP`, `-A FORWARD -o <alien> -j DROP`. Persistent (writing `rules.v4` *is* the reboot-persistence), reversible, diffable, and visible in the artifact an operator reads. This hardens INPUT **per interface** without flipping the INPUT chain's policy — the risk `ruleset-renderer.ts` already declines to take.
2. **Applied at runtime** — `ip link set <iface> down`. Immediate, and the only thing that actually takes the address off the segment. Same class of runtime state as `ensureIpAssigned`, which is explicitly not reboot-persistent.

**Order is load-bearing: rules first, link second**, and the link step runs only after `applyRenderedConfig` reports success. Bringing the link down first opens a window with neither protection nor connectivity, and leaves a link down after a ruleset that failed validation and rolled back.

**The ceiling, stated:** after a reboot the link returns, and the persisted DROP rules still isolate it — fail-safe, not fail-open. Making link-down survive a reboot means owning the box's network configuration (netplan/ifupdown), a far larger surface than this change should take.

**Scope, after the D5 amendment:** this applies ONLY to an interface that appeared after a baseline (D12). On a firewall celilo is onboarding, an unattributable interface produces an error and nothing is applied to the box at all — celilo does not reach into a device it does not yet understand.

## D7. The simulator's public edge is renumbered

**Problem.** `100.100.0.0/24` is carrier-grade NAT space, and the e2e topology uses it as the public internet. That is what forces `isInternalIp` to treat CGNAT as public, which is defect 2 — the suite depends on the wrong answer, which is why a green run has never caught it.

The deeper fault is whose interface it is. Only ISP equipment holds a carrier address. In celilo's topology that boundary is `greenwave`, and it never hands its carrier side to the `iptables` firewall. The simulator gave fw-main an ISP's interface, making a celilo firewall play a role it never plays in production.

**Decision.** Renumber the `isp-external` network from `100.100.0.0/24` to `203.0.113.0/24` (TEST-NET-3, RFC 5737). Both boxes on it then hold honest addresses: `greenwave` as the thing that genuinely knows the real public IP, and — in the direct-internet topology, where there is no ISP router — fw-main as a firewall that genuinely owns a public edge.

The alternative, a configurable CGNAT policy, gives "what counts as public" two sources of truth. This repo has been bitten by that shape at least four times, all with the zone list, all found late.

Scope is bounded: `externalWanIp()` and `externalWanSubnet()` in `packages/e2e/src/types.ts` already centralise the address, with the remaining literals concentrated in `docker-compose-generator.ts` and a handful of `config/routing/*.sh` and DNS zone files. It touches `packages/e2e/config/`, so **`cele2e build-infra` is required**.

**This does not mean every topology needs greenwave.** After the renumber, `direct-internet` is honest: fw-main holds a genuinely public address, which is a real deployment — a VPS firewall, or a home connection with a bridged modem where the Linux box does PPPoE itself. What it does mean is that the two topologies exercise *different* classification paths — `direct-internet` finds an edge, `default` finds none and delegates — and 17 e2e files currently run `direct-internet` while production runs `default`. A fleet-wide outage already reached production through that skew, documented in `downstream-egress-converge.test.ts`. So the classification tests run `default`, and the topology is named on every one (tasks §10). Rebalancing the suite as a whole is broader than this change and is tracked separately.

## D8. Tests declare every zone their firewall is wired for — structurally

**Problem.** `deployFirewall` defaults to `['dmz','app','secure']` while ~20 call sites pass `['dmz']`, and the compose generator wires fw-main to `internal`/`dmz`/`app`/`secure` **unconditionally**, whatever the test declared. Under this change the undeclared legs classify alien, so those tests break — correctly. A test that under-declares is a bug in the test.

**Decision.** Not 20 edits. `deployFirewall` derives the declared zone list from **the topology it actually builds**, since the compose generator is the source of truth for which NICs exist. `opts.zones` keeps its real meaning — which zones get `provided_networks` written to system config — and stops doubling as a second, silently-wrong statement about the box's hardware.

That makes under-declaring structurally impossible rather than a discipline every future test author has to remember, and removes one more hand-maintained copy of a list something else already knows. A test that genuinely wants a firewall with fewer legs changes the topology, which is the honest way to say it.

## D9. The production shape is covered, and picking the other one is a stated choice

**Problem.** The classifier has two branches and they split along the e2e topology line: under `direct-internet` fw-main owns a public edge and `externalEdge()` returns it; under `default` it holds only RFC1918 legs, returns no edge, and exposure delegates upstream. The second is production.

17 e2e files run `direct-internet`. `default` is already the builder's default, so each of those is an explicit opt-out — and none of the ones sampled says why, which means it is inherited by copy-paste rather than chosen. The suite's coverage is therefore concentrated on the shape the fleet does not have, by habit.

This has already cost an outage. `downstream-egress-converge.test.ts` exists because a `module deploy caddy` took the fleet offline, and its header names the cause: *"the caddy tests all run the `direct-internet` topology… This test runs the DEFAULT topology… the production shape."* It is the same failure mode `types.ts` records for `managementZone`, named there as why the control-plane-network bug reached production. Two incidents, one cause: an assumption that is accidentally true in every test because the suite only builds one shape.

**Decision.** This change owns the problem end to end. celilo#673 is absorbed, not deferred.

**Flip the opt-outs.** Every one of the 17 that has no reason to be one moves to `default`. The tests asserting public reachability go first — under `direct-internet` a public name resolves to fw-main's own address and one DNAT lands it; under `default` it resolves to greenwave, which DNATs to fw-main's natIp, which DNATs to the service, and `exposeService` has to walk the delegation chain to learn the address at all. For those tests the two-hop shape is not merely also-valid, it is the faithful one.

**Fix what the flip surfaces.** A test that fails on the two-hop path is reporting one of two things: an assumption in the test that only holds with one hop, or a real defect in delegation, DNAT chaining or return routing that nothing has exercised. The second is the entire reason this section exists. Neither is resolved by putting the test back on one hop.

**A test that stays on `direct-internet` says why** — it is modelling a VPS firewall or a bridged modem, and names which. The cost of the current situation was not that anyone chose wrong; it was that nobody chose at all.

**A recurrence gate**, in the shape the repo already uses for `zone-options-cover-network-zones`: a static test over the enumerated path list, failing when a listed behaviour has no test running its topology. Its own weakness is stated in its header rather than only here — it is only as good as that list, which has to grow when a new topology-specific path appears.

**Sequencing, which is load-bearing rather than bookkeeping.** This work lands *before* any classification code, as its own PRs. Not to keep the design PR small — because a flip performed while classification is in flight produces failures that could be either cause, and the valuable case (a genuine two-hop defect that has been hiding for months) is precisely the one that gets read as "the new design broke it." Run against current behaviour, every failure is attributable by construction. Classification then lands on a suite that already covers the shape the fleet runs, which is the only shape its own correctness can be judged in.

## D10. One containment function

**Problem.** Three implementations of "is this IP inside this CIDR" exist, and they do not agree:

- `apps/celilo/src/services/zone-detector.ts` `ipInSubnet` — `mask = ~((1 << (32 - prefixLength)) - 1)`, which for `/0` shifts by 32 (a no-op in JS) and yields a mask matching nothing instead of everything;
- `modules/iptables/scripts/iptables-rules.ts` `subnetContains` — masks `/0` explicitly, with a comment saying why;
- `packages/e2e/src/zone-classifier.ts` `inCidr` — a third, also correct.

**Decision.** One implementation, in `@celilo/capabilities` beside the classifier, and the other two deleted outright. Not aliased, not re-exported from their old homes: an old name left in place is where the next divergence hides.

## D11. The default route must leave through the configured upstream zone or `external`

**Problem.** celilo never stated where a firewall's default route is allowed to
live. The old design worked around the consequences instead: it self-acknowledged
whatever interface happened to carry it, so that enforcement could not sever the
uplink.

**Decision.** State the invariant directly. The interface carrying the default
route SHALL be classified as the provider's configured `upstream_zone` or as
`external`. `upstream_zone` defaults to `internal` for compatibility. Anything
else is a blocking finding.

Those are the only two shapes that exist:

- **`external`** — the firewall owns the WAN and egresses through its own public
  leg. A VPS firewall, or a bridged modem with the Linux box doing PPPoE.
- **configured upstream zone** — the firewall is downstream and egresses via an
  upstream router on that declared segment. A fleet may use the dedicated,
  non-placement `upstream` role so protected `internal` workloads remain behind
  the firewall; old fleets retain `internal` by default.

A default route on any other interface means the fleet's egress leaves through a
segment celilo does not understand, which is worth stopping for.

This replaces self-acknowledgement rather than supplementing it. Under this rule
the default-route interface is in a declared zone by definition, so it can never
classify `alien`, so there is nothing for enforcement to sever.

## D12. The interface baseline

**Problem.** D5 distinguishes "an interface celilo has never seen" from "an
interface that appeared after celilo understood this box". That requires
remembering what it understood.

**Decision.** On the first converge where **every** interface classifies `zone`
or `external` — no alien, no findings — celilo records that interface set as the
firewall's baseline, in the **firewall module's config**.

D4 says classification is recomputed and only statements of intent are persisted.
The baseline is not a cached classification: it is a record that an operator
brought this firewall to a fully-understood state, which is a statement of intent
and cannot be recomputed from the live box. The classification itself is still
derived fresh every converge.

Because onboarding refuses until nothing is alien, the baseline can only ever be
a state someone signed off on. An attacker's interface cannot be captured into it
— onboarding would not have completed.
