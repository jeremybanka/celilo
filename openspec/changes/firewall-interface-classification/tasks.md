**The order below is load-bearing.** The e2e infrastructure groups (§1–§3) land *before* any classification code, each as its own PR. That is not scope creep — it is what makes their failures readable. Flipping a test to the two-hop topology while classification code is in flight produces failures that could be either, and the interesting case (a genuine two-hop defect that has been hiding) is exactly the one that gets misattributed. Run them against current behaviour and every failure is attributable by construction. Classification then lands on a suite that already covers the shape production runs.

## 1. The simulator's public edge (D7)

- [x] 1.1 Renumber `isp-external` from `100.100.0.0/24` → `203.0.113.0/24` (TEST-NET-3): `externalWanIp()`, `externalWanSubnet()`, `docker-compose-generator.ts`, `config/routing/*.sh`, the DNS zone templates, and the observer's public resolver
- [x] 1.2 Delete the CGNAT carve-out in `packages/e2e/src/zone-classifier.ts` — it documented the exemption this renumber removes
- [x] 1.3 `cele2e build-infra` **is required** — `packages/e2e/config/` changes. Say so in the PR body
- [x] 1.4 Grep for stragglers; the literal appears in ~44 files, most of them prose and fixtures
- [ ] 1.5 `cele2e run --all` — the addresses are load-bearing across the whole suite, so a targeted run is not enough here

## 2. Make the suite cover the production shape (D9)

This change owns the problem end to end, not just a guard against it. The suite currently concentrates on `direct-internet` — one firewall owning the WAN — while the fleet runs `default`: greenwave holds the WAN, celilo's firewall is downstream with only RFC1918 legs, and every exposure delegates upstream. Two production outages have already come through that gap, and the repo says so in nearly the same words each time (`downstream-egress-converge.test.ts` on the fleet-offline incident; `types.ts` on `managementZone` and the control-plane-network bug).

`default` is already the builder's default, so each of the 17 is an explicit opt-out that nobody wrote a reason for.

- [x] 2.1 Enumerate the paths reachable ONLY under `default` — no external edge, upstream delegation, two-hop DNAT chaining, scoped rather than blanket MASQUERADE, ACME validation against the upstream's address — and the paths reachable only under `direct-internet`. This list is the specification for everything below
- [x] 2.2 Flip every one of the 17 `direct-internet` opt-outs that has no reason to be one. Start with the tests asserting public reachability (`celilo-website/*`, `celilo-registry`, `forgejo`), where `direct-internet` is actively the less faithful shape
- [x] 2.3 A test that stays on `direct-internet` states WHY at the call site — it is modelling a VPS firewall or a bridged modem, a real deployment, and says which
- [x] 2.4 **Fix what the flip surfaces; do not work around it.** A test that fails on the two-hop path is reporting either a wrong assumption in the test or a genuine defect in delegation, DNAT chaining or return routing that nothing has exercised. The second kind is the whole reason this group exists. Neither is resolved by reverting the test to one hop
- [ ] 2.5 Every path from 2.1 has at least one test under the topology that reaches it
- [x] 2.6 Recurrence gate, in the shape of `zone-options-cover-network-zones.test.ts`: a static test over the 2.1 list that fails when a listed behaviour has no test running its topology
- [x] 2.7 The gate's own weakness, in its header: it is only as good as the path list, and a new topology-specific path must be added to it. Say so where the next reader will see it, not only in the design doc
- [x] 2.8 **Prove the gate**: delete the `default` coverage for one listed behaviour and confirm it fails, naming that behaviour (Rule 7.6)
- [ ] 2.9 Closes celilo#673 — the sweep and the gate both

## 3. e2e declares what it wires (D8)

- [x] 3.1 `deployFirewall` derives the declared zone list from the topology it builds, so `opts.zones` stops doubling as a claim about the box's NICs
- [x] 3.2 `opts.zones` keeps its real meaning: which zones get `provided_networks` written to system config
- [x] 3.3 Verify no call site needs editing after 3.1 — if any does, the derivation is incomplete
- [x] 3.4 A test asserting the declared zone list matches the compose topology, so under-declaring cannot return

## 4. The shared classifier

Pure, no I/O, no DB — so every rule below is unit-testable without a firewall.

**Amended 2026-08-13** (see design.md "Amendments"): the `acknowledged` role is
deleted, `external` is a residual rather than a subnet match, and the
default-route interface is constrained by D11 instead of self-acknowledged.

- [x] 4.1 In `@celilo/capabilities`: `isPubliclyRoutable(ip)` — false for RFC 1918, RFC 6598 (`100.64.0.0/10`), loopback, link-local, multicast and reserved; true for everything else that parses (design D1)
- [x] 4.2 One `subnetContains(cidr, ip)` beside it, handling `/0` correctly, and **delete** `zone-detector.ipInSubnet` and `e2e/zone-classifier.inCidr` outright — no alias, no re-export from the old paths (D10, Rule 3.9)
- [x] 4.3 `classifyInterfaces(table, declaration) → InterfaceClassification[]` resolving `zone → external → alien`, first match winning (D1). `external` is the RESIDUAL — routable and claimed by no declared zone — and is never subnet-matched; there is no `network.external.subnet`
- [ ] 4.4 **DELETED.** Self-acknowledgement is replaced by D11: the default-route interface must classify `internal` or `external`, so it cannot be `alien` and there is nothing to rescue it from. Anything else is a blocking finding — see 4.8
- [x] 4.5 `externalEdge(classifications)` returning the single `external` interface, `null` when there is none, and a distinguishable **ambiguous** result when there is more than one and none is designated
- [x] 4.6 Unit-test the boundaries: `100.63.255.255` / `100.64.0.0` / `100.127.255.255` / `100.128.0.0`, and `203.0.113.1` must be publicly routable
- [x] 4.7 Unit-test the case that motivated this: five RFC1918 legs, three declared → three `zone`, two `alien`, zero `external`. (Amended: the management leg is no longer self-acknowledged. If it is undeclared it IS alien, which is what onboarding refuses on)
- [x] 4.8 `defaultRouteFinding(classifications, defaultRouteIface, upstreamZone)` — a blocking finding unless that interface classifies as the configured upstream zone or `external` (D11), naming the interface and what it did classify as; omitted upstreamZone remains `internal`
- [x] 4.9 Unit-test D11 both ways: default route on the configured upstream leg and on the external leg both pass; protected `internal` fails when a separate `upstream` is configured; on a dmz leg, an undeclared leg, or an absent interface, each produces the finding

## 5. Retire the two disagreeing classifiers

After this group there is exactly one implementation. Delete the old names rather than leaving them to drift again.

- [x] 5.1 `isInternalIp` and `parseExternalInterface` (`modules/iptables/scripts/iptables-rules.ts`) become thin selectors over §4 — no independent range logic left inside. `isInternalIp` is DELETED outright (Rule 3.9); its one production caller now selects over `isPubliclyRoutable`, and the module's `subnetContains` re-exports the shared one instead of reimplementing it
- [x] 5.2 `detectZoneFromIp` returns `NetworkZone | 'unknown'`, never `'external'` on no-match. Change the RETURN TYPE first and let `tsc` enumerate the callers (Rule 3.9(a))
- [x] 5.3 `machine add`'s *machine* zone: `unknown` + a publicly routable address → `external`; `unknown` + anything else → fail asking for `--zone`. A private address in no declared subnet is un-zoneable, not external
- [x] 5.4 `machine add`'s per-interface listing prints the role vocabulary, not `(external)/(internal)`
- [x] 5.5 `MachineRole` router detection currently filters an `'unknown'` that can never occur — re-derive it from the real classification now that `'unknown'` exists
- [x] 5.6 Update `zone-detector.test.ts`: the case asserting a public address returns `external` stays; add the no-match-private case asserting `'unknown'`
- [x] 5.7 **Prove the old behaviour is gone**: a test that fails against pre-change code because it asserts three RFC1918 legs are NOT `external` (Rule 7.6)

## 6. Carrier-grade NAT

**Rewritten 2026-08-13.** The original section had celilo delegate upstream on a
carrier address and carry on. That is a guess dressed as a policy: celilo does
not know what a carrier interface is for, whether to NAT on it, or what reach it
should have. It refuses instead (design D2, amended).

A carrier address should never appear on a celilo-managed firewall — only ISP
equipment holds one, and in celilo's topology that boundary is greenwave. The
simulator manufactured the case and D7 removed it. What remains is a guard, and
it stays small deliberately.

- [x] 6.1 An interface whose address is in RFC 6598 produces a **blocking** converge finding naming the interface and the address. No delegation, no fallback, no proceeding
- [x] 6.2 `externalEdge()` never returns an RFC 6598 address (already true via 4.1 — assert it)
- [ ] 6.3 **DELETED** — was "exposeService's failure gains the reason". The blocking finding carries the message; `nonRoutableReason()` is deleted with it
- [ ] 6.4 **DELETED** — was a `celilo audit` line for a carrier uplink. The blocking finding is louder than an audit line
- [ ] 6.5 **DELETED** — was "keeps its egress translation and is not alien". Nothing proceeds, so there is nothing to keep
- [x] 6.6 Unit-test: a `100.64/10` interface yields the blocking finding, and never appears as an external edge

## 7. Ambiguous external edge

- [x] 7.1 Two or more `external` interfaces with no designation → blocking finding `ambiguous-external-edge`, naming every candidate interface and address
- [x] 7.2 Designation reads the firewall's existing `zone.external.ip` config — no new setting
- [x] 7.3 Unit-test: two public addresses, none designated → refuse; one designated → proceed with that one; exactly one → no designation needed
- [x] 7.4 **Prove it**: the same input silently returned the first interface before this change

## 8. Onboarding, the baseline, and enforcement

**Rewritten 2026-08-13** (design D5 amended, D12 new). `interface_policy`
(`report`/`enforce`) is deleted: what celilo does about an alien interface is
decided by WHEN it appeared, not by a toggle. The operator `acknowledge` command
and its store are deleted with it — see the D1 amendment for why "leave this
interface alone" was never an expressible state.

- [x] 8.1 Onboarding (no baseline): any interface classifying `alien` is a **blocking** finding naming every one by interface and address. Nothing is applied to the box
- [x] 8.2 `celilo firewall interface list <firewall>` — the classification, on demand, no side effects
- [ ] 8.3 **DELETED** — was `celilo firewall interface acknowledge`. An acknowledged interface got no FORWARD rules, no INPUT rules, and `:INPUT ACCEPT`, so it was exposed rather than protected. Declare a zone for it instead
- [ ] 8.4 **DELETED** — was `celilo firewall interface enforce`, the interview-gated toggle. There is no toggle
- [x] 8.5 Record the baseline (D12) on the first converge where every interface is `zone` or `external` and there are no findings — into the firewall module's config
- [x] 8.6 After a baseline: an interface NOT in it and classifying `alien` is disabled — render `-A INPUT -i <alien> -j DROP`, `-A FORWARD -i <alien> -j DROP`, `-A FORWARD -o <alien> -j DROP`, without changing the `INPUT` chain policy (D6)
- [x] 8.7 `ip link set <iface> down`, **after** `applyRenderedConfig` reports success and never before
- [x] 8.8 Bus event + alert on every disable, naming firewall and interface, so an unattended converge's action is visible after the fact
- [x] 8.9 Add the CLI surface to `src/cli/completion.ts`, run `bun run test:completion`, and regenerate with `completions/install-zsh-completion.sh`
- [x] 8.10 Unit-test: onboarding with an alien interface applies NOTHING to the box — no ruleset, no link change
- [x] 8.11 Unit-test: a failed or rolled-back apply brings no link down
- [x] 8.12 Unit-test: an interface present in the baseline never gets disabled, even if a later declaration change would make it alien — the baseline is what "known good" means
- [x] 8.13 Unit-test: the default-route interface is never disabled (D11 makes it `internal` or `external`, so this asserts the invariant holds end to end)
- [x] 8.14 **Prove the split** (Rule 7.6): the same alien interface errors at onboarding and is disabled after a baseline. One test, two states, opposite outcomes

## 9. wireguard declares before it creates

> **SUPERSEDED 2026-08-15 by `networks-are-declared-not-written`.** This whole
> group is a discipline that exists to survive a hazard that change removes.
> Ordering two side effects inside a hook can only ever narrow the window, never
> close it: a consumer that captured config BEFORE the hook started cannot see a
> value the hook writes, whatever order the hook writes it in. That is what
> actually happened (celilo#759) — the ordering here was already correct and
> `wg0` was still unattributable.
>
> Under require-don't-define, `wireguard` no longer writes the declaration at
> all. It declares `requires.networks: [{name: control-plane-vpn}]`, and the
> deploy will not reach any hook until that network is defined, so the interface
> is attributable the moment it exists — with no ordering to remember and no
> window to narrow. 9.1 and 9.2 are deleted rather than kept as belt-and-braces:
> a test asserting the order of two side effects, one of which no longer happens,
> can only mislead the next reader about where the safety comes from.
>
> 9.4 survives, restated — see that item.

- [x] ~~9.1 Move `applySystemConfig(['network.control-plane-vpn.subnet=…'])` **above** the interface activation in `on_install`~~ — DELETED; the module no longer writes the declaration
- [x] ~~9.2 Unit-test the ORDER, not just that both happen~~ — DELETED; the ordering carries no meaning once nothing is written at run time
- [ ] 9.3 **DROPPED 2026-08-13** — was "`on_uninstall` withdraws the declaration". Wrong under the amended design, and dropped with the operator's sign-off. `on_uninstall` deliberately LEAVES the interface running: it is the operator's recovery path into the firewall. The declaration describes the NETWORK, not the module (D3), and that network still exists after the module is removed — so withdrawing it would make a deliberately-running interface classify `alien`, reported as unaccounted for indefinitely. (It would not be disabled: the interface is in the baseline, and D12 protects baselined interfaces from a declaration change.) Withdrawing would also have required a new `celilo system config unset` verb that does not exist
- [x] 9.4 `health_check` asserts `wg0` still resolves to the control-plane-VPN zone — the property that keeps the tunnel alive across an unrelated converge. RESTATED after the supersession: the check now catches DIVERGENCE (celilo's network changed after the module last resolved its config) rather than a module forgetting to write, and its remediation points at `celilo system config set`, since the module has no path to restore it

## 10. Report it where an operator looks

- [x] 10.1 `celilo audit`: per-firewall interface classification, alien interfaces by name and address, and any blocking finding (carrier-NAT interface, ambiguous external edge, default route on the wrong leg). No acknowledgements — the role is deleted. **The baseline line is deferred to §8.5**, which is what creates the baseline; reporting "no baseline" for every firewall before it exists would be accurate and useless
- [x] 10.2 A fully declared firewall produces no interface findings
- [x] 10.3 Update `apps/celilo/CELILO_SUBSYSTEMS.md` (the classifier, the `celilo firewall interface` surface) and `CELILO_CORE_MODULES.md` (`wireguard`'s declare-before-create ordering)

## 11. End-to-end

Each test must be able to fail for the right reason. A test that passes against pre-change code proves nothing.

Every test names its topology. After §2 the suite covers both shapes properly, so this group only has to add what classification itself needs — but the classification tests still run `default`, because that is what the fleet is.

- [x] 11.1 E2E (**default**): deploy the firewall, assert the classification names every leg with the right role, zero alien once §3 lands, and **no external edge** — the production shape — `modules/iptables/e2e/firewall-interface-classification.test.ts`. Asserted via the recorded baseline (every leg, deduped) plus the absence of any publicly routable address on the box, rather than the CLI reporting on itself
- [x] 11.2 E2E (**direct-internet**): the same firewall with a public leg classifies it `external` and owns the edge. Both shapes, or the classifier is only half tested — `modules/iptables/e2e/firewall-interface-external-edge.test.ts`. The WAN leg matches no declared subnet exactly as an alien segment does; only routability separates them, so the assertion is that this converge SUCCEEDS and the firewall translates out of that interface
- [x] 11.3 E2E (**default**): onboarding a firewall with an interface nothing declares REFUSES — the finding names it, and nothing is applied to the box
- [x] 11.4 E2E (**default**): converge clean to record a baseline, THEN add an undeclared interface and converge again; assert by **real signal** — the new segment can no longer reach a service on the firewall host, not merely that a rule string is present — a live peer on the undeclared segment opens a TCP session to the firewall before the converge and cannot after
- [x] 11.5 E2E (**default**): the wireguard tunnel survives a converge driven by an unrelated module, on a firewall WITH a baseline. This is the whole point of §9, and it is now load-bearing rather than tidy: declare-before-create is what stops celilo shutting the module's own tunnel down — `modules/wireguard/e2e/wireguard-deploy.test.ts`: `wg0` is IN the baseline and carries no isolation rules. Reach surviving is the symptom; attribution is the cause, and only the cause can regress silently. It FAILED first: the declaration was invisible to the classifier
- [x] 11.6 E2E (**default**): a converge never disables the default-route interface (D11 says it is `internal` or `external`, so this asserts the invariant end to end)
- [x] 11.7 E2E: the no-op property — a fully declared firewall with a baseline renders byte-identically to before this change, under **both** topologies — as the assertable form: a converge with nothing changed renders an identical ruleset, under both topologies. "Identical to before this change" is not observable at runtime
- [x] 11.8 Firewall-adjacent regressions: `iptables-deploy`, `caddy-direct-internet`, `downstream-egress-converge`, `split-horizon-views`, `wireguard-deploy` — all five pass
- [ ] 11.9 `cele2e run --all` before any live rollout — the blast radius is the firewall ruleset

## 12. Ship it

- [ ] 12.1 `bunx biome check .` + `bun run check:typecheck` + `bun run check:modules` clean; affected unit tests pass
- [ ] 12.2 A changeset for the workspace packages (`@celilo/capabilities`, `@celilo/cli`, `@celilo/e2e`); `.changeset/config.json`'s `ignore` list is empty, so every one takes a normal changeset
- [ ] 12.3 Bump `modules/iptables/manifest.yml#version` and `modules/wireguard/manifest.yml#version` — module content changes are version bumps, not changesets
- [ ] 12.4 **Three delivery paths, all required.** `@celilo/capabilities` → npm **and republish every consuming module** (a module runs the capability code it bundles, ISS-0104). The modules → registry → `module update`. `@celilo/cli` → `.deb` → apt on celilo-mgr. Ship two of three and classification disagrees with itself across the fleet — the exact failure this change removes
- [ ] 12.5 **Dry-run converge against the live fleet and read the output** before deploying anything. `config.dryRun` already runs the checks

## 13. The live fleet — ordered, and the order is the safety

Every step below is the operator's to run. Recording the baseline (13.4) arms automatic disabling of any interface that appears afterwards; do not run it holding the VPN as your only way to the box.

- [ ] 13.1 Deploy and read the classification. Expect the converge to REFUSE at onboarding, naming exactly one unaccounted interface: `wg0` at `10.255.255.1`. Nothing is applied
- [ ] 13.2 Deploy `wireguard` (`wireguard-module` §8.1), which declares `network.control-plane-vpn.subnet`
- [ ] 13.3 Re-answer the firewall's zone interview so the leg is `zone.control-plane-vpn.ip`, not `zone_ip_external` (`firewall-converge-safety` §7.11 owns that rename; this change only depends on it)
- [ ] 13.4 Confirm the classification reports **zero** alien interfaces, which is what lets the converge succeed and record the baseline (D12). There is no enforcement switch to throw — from that point a NEW undeclared interface is disabled automatically, so do this with a console or internal-zone path available
- [ ] 13.5 Verify by real signal, not by the converge's verdict: reach a service in a segmented zone over the VPN, and SSH from the control plane into a box in each managed zone
