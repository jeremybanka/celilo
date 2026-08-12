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

- [ ] 2.1 Enumerate the paths reachable ONLY under `default` — no external edge, upstream delegation, two-hop DNAT chaining, scoped rather than blanket MASQUERADE, ACME validation against the upstream's address — and the paths reachable only under `direct-internet`. This list is the specification for everything below
- [ ] 2.2 Flip every one of the 17 `direct-internet` opt-outs that has no reason to be one. Start with the tests asserting public reachability (`celilo-website/*`, `celilo-registry`, `forgejo`), where `direct-internet` is actively the less faithful shape
- [ ] 2.3 A test that stays on `direct-internet` states WHY at the call site — it is modelling a VPS firewall or a bridged modem, a real deployment, and says which
- [ ] 2.4 **Fix what the flip surfaces; do not work around it.** A test that fails on the two-hop path is reporting either a wrong assumption in the test or a genuine defect in delegation, DNAT chaining or return routing that nothing has exercised. The second kind is the whole reason this group exists. Neither is resolved by reverting the test to one hop
- [ ] 2.5 Every path from 2.1 has at least one test under the topology that reaches it
- [ ] 2.6 Recurrence gate, in the shape of `zone-options-cover-network-zones.test.ts`: a static test over the 2.1 list that fails when a listed behaviour has no test running its topology
- [ ] 2.7 The gate's own weakness, in its header: it is only as good as the path list, and a new topology-specific path must be added to it. Say so where the next reader will see it, not only in the design doc
- [ ] 2.8 **Prove the gate**: delete the `default` coverage for one listed behaviour and confirm it fails, naming that behaviour (Rule 7.6)
- [ ] 2.9 Closes celilo#673 — the sweep and the gate both

## 3. e2e declares what it wires (D8)

- [ ] 3.1 `deployFirewall` derives the declared zone list from the topology it builds, so `opts.zones` stops doubling as a claim about the box's NICs
- [ ] 3.2 `opts.zones` keeps its real meaning: which zones get `provided_networks` written to system config
- [ ] 3.3 Verify no call site needs editing after 3.1 — if any does, the derivation is incomplete
- [ ] 3.4 A test asserting the declared zone list matches the compose topology, so under-declaring cannot return

## 4. The shared classifier

Pure, no I/O, no DB — so every rule below is unit-testable without a firewall.

- [ ] 4.1 In `@celilo/capabilities`: `isPubliclyRoutable(ip)` — false for RFC 1918, RFC 6598 (`100.64.0.0/10`), loopback, link-local, multicast and reserved; true for everything else that parses (design D1)
- [ ] 4.2 One `subnetContains(cidr, ip)` beside it, handling `/0` correctly, and **delete** `zone-detector.ipInSubnet` and `e2e/zone-classifier.inCidr` outright — no alias, no re-export from the old paths (D10, Rule 3.9)
- [ ] 4.3 `classifyInterfaces(table, declaration) → InterfaceClassification[]` resolving `zone → acknowledged → external → alien`, first match winning (D1)
- [ ] 4.4 Self-acknowledge the interface carrying the default route and the one holding `firewall_ip`; emit a **warning** when either is otherwise undeclared, never a refusal (D1)
- [ ] 4.5 `externalEdge(classifications)` returning the single `external` interface, `null` when there is none, and a distinguishable **ambiguous** result when there is more than one and none is designated
- [ ] 4.6 Unit-test the boundaries: `100.63.255.255` / `100.64.0.0` / `100.127.255.255` / `100.128.0.0`, and `203.0.113.1` must be publicly routable
- [ ] 4.7 Unit-test the case that motivated this: five RFC1918 legs, three declared → three `zone`, one self-`acknowledged` (the management leg), one `alien`, zero `external`

## 5. Retire the two disagreeing classifiers

After this group there is exactly one implementation. Delete the old names rather than leaving them to drift again.

- [ ] 5.1 `isInternalIp` and `parseExternalInterface` (`modules/iptables/scripts/iptables-rules.ts`) become thin selectors over §4 — no independent range logic left inside. `isInternalIp` has exactly one production caller, so this is a small, contained change
- [ ] 5.2 `detectZoneFromIp` returns `NetworkZone | 'unknown'`, never `'external'` on no-match. Change the RETURN TYPE first and let `tsc` enumerate the callers (Rule 3.9(a))
- [ ] 5.3 `machine add`'s *machine* zone: `unknown` + a publicly routable address → `external`; `unknown` + anything else → fail asking for `--zone`. A private address in no declared subnet is un-zoneable, not external
- [ ] 5.4 `machine add`'s per-interface listing prints the role vocabulary, not `(external)/(internal)`
- [ ] 5.5 `MachineRole` router detection currently filters an `'unknown'` that can never occur — re-derive it from the real classification now that `'unknown'` exists
- [ ] 5.6 Update `zone-detector.test.ts`: the case asserting a public address returns `external` stays; add the no-match-private case asserting `'unknown'`
- [ ] 5.7 **Prove the old behaviour is gone**: a test that fails against pre-change code because it asserts three RFC1918 legs are NOT `external` (Rule 7.6)

## 6. Carrier-grade NAT

No new class, no new role, no new store — the existing upstream-delegation path does the work (D2).

- [ ] 6.1 `externalEdge()` never returns an RFC 6598 address, so a firewall holding one reports no edge and `exposeService` delegates upstream
- [ ] 6.2 The carrier interface is not `alien`: it carries the default route, so §4.4 self-acknowledges it, and it keeps its egress translation
- [ ] 6.3 With no upstream, `exposeService`'s existing failure gains the reason — name carrier-grade NAT and the observed address, because "no external interface found" does not convey it
- [ ] 6.4 `celilo audit` line when a firewall's uplink holds a carrier address
- [ ] 6.5 Unit-test: a `100.64/10` uplink yields no external edge, is not alien, keeps translation, and delegates when an upstream exists
- [ ] 6.6 Unit-test: `exposeService` never returns a carrier address, so `registerHost` can never receive one

## 7. Ambiguous external edge

- [ ] 7.1 Two or more `external` interfaces with no designation → blocking finding `ambiguous-external-edge`, naming every candidate interface and address
- [ ] 7.2 Designation reads the firewall's existing `zone.external.ip` config — no new setting
- [ ] 7.3 Unit-test: two public addresses, none designated → refuse; one designated → proceed with that one; exactly one → no designation needed
- [ ] 7.4 **Prove it**: the same input silently returned the first interface before this change

## 8. Enforcement

- [ ] 8.1 `interface_policy` in the firewall module's config, `report | enforce`, defaulting to `report` (D5)
- [ ] 8.2 `celilo firewall interface list <firewall>` — the classification, on demand, no side effects
- [ ] 8.3 `celilo firewall interface acknowledge <firewall> <iface> --reason "..."` and its withdrawal; persisted with the reason
- [ ] 8.4 `celilo firewall interface enforce <firewall>` — presents the classification and the exact set that would be disabled, then confirms via an **event-bus interview question**, never a direct CLI prompt
- [ ] 8.5 Render `-A INPUT -i <alien> -j DROP`, `-A FORWARD -i <alien> -j DROP`, `-A FORWARD -o <alien> -j DROP` — without changing the `INPUT` chain policy (D6)
- [ ] 8.6 `ip link set <iface> down`, **after** `applyRenderedConfig` reports success and never before
- [ ] 8.7 Bus event + alert on every disable, naming firewall and interface, so an unattended converge's action is visible after the fact
- [ ] 8.8 Add the CLI surface to `src/cli/completion.ts`, run `bun run test:completion`, and regenerate with `completions/install-zsh-completion.sh`
- [ ] 8.9 Unit-test: `report` mode renders no DROP lines and touches no link
- [ ] 8.10 Unit-test: a failed or rolled-back apply brings no link down
- [ ] 8.11 Unit-test: neither the default-route interface nor the `firewall_ip` interface is ever disabled, whatever the declarations say
- [ ] 8.12 **Prove the gate**: a converge cannot reach `enforce` without the interview being answered (Rule 7.6)

## 9. wireguard declares before it creates

- [ ] 9.1 Move `applySystemConfig(['network.control-plane-vpn.subnet=…'])` **above** the interface activation in `on_install` — currently the interface comes up first (~line 126) and the declaration lands at line 149, leaving a window where `wg0` is unaccounted for (D3)
- [ ] 9.2 Unit-test the ORDER, not just that both happen: a converge firing after the declaration must never see `wg0` as `alien`
- [ ] 9.3 `on_uninstall` withdraws the declaration
- [ ] 9.4 `health_check` asserts `wg0` still resolves to the control-plane-VPN zone — the property that keeps the tunnel alive across an unrelated converge

## 10. Report it where an operator looks

- [ ] 10.1 `celilo audit`: per-firewall interface classification, alien interfaces by name and address, the policy, acknowledgements with reasons, self-acknowledged-but-undeclared warnings, and any carrier-NAT uplink
- [ ] 10.2 A fully declared firewall produces no interface findings
- [ ] 10.3 Update `apps/celilo/CELILO_SUBSYSTEMS.md` (the classifier, the `celilo firewall interface` surface) and `CELILO_CORE_MODULES.md` (`wireguard`'s declare-before-create ordering)

## 11. End-to-end

Each test must be able to fail for the right reason. A test that passes against pre-change code proves nothing.

Every test names its topology. After §2 the suite covers both shapes properly, so this group only has to add what classification itself needs — but the classification tests still run `default`, because that is what the fleet is.

- [ ] 11.1 E2E (**default**): deploy the firewall, assert the classification names every leg with the right role, zero alien once §3 lands, and **no external edge** — the production shape
- [ ] 11.2 E2E (**direct-internet**): the same firewall with a public leg classifies it `external` and owns the edge. Both shapes, or the classifier is only half tested
- [ ] 11.3 E2E (**default**): an interface the topology wires but nothing declares classifies `alien` and is REPORTED, with nothing disabled
- [ ] 11.4 E2E (**default**): enable enforcement, converge, and assert by **real signal** — the alien segment can no longer reach a service on the firewall host, not merely that a rule string is present
- [ ] 11.5 E2E (**default**): the wireguard tunnel survives an enforcing converge driven by an unrelated module. This is the whole point of §9, and the live fleet runs `default`
- [ ] 11.6 E2E (**default**): an enforcing converge never disables the management or default-route interface
- [ ] 11.7 E2E: the no-op property — a fully declared firewall in `report` mode renders byte-identically to before this change, under **both** topologies
- [ ] 11.8 Firewall-adjacent regressions: `iptables-deploy`, `caddy-direct-internet`, `downstream-egress-converge`, `split-horizon-views`, `wireguard-deploy`
- [ ] 11.9 `cele2e run --all` before any live rollout — the blast radius is the firewall ruleset

## 12. Ship it

- [ ] 12.1 `bunx biome check .` + `bun run check:typecheck` + `bun run check:modules` clean; affected unit tests pass
- [ ] 12.2 A changeset for the workspace packages (`@celilo/capabilities`, `@celilo/cli`, `@celilo/e2e`); `.changeset/config.json`'s `ignore` list is empty, so every one takes a normal changeset
- [ ] 12.3 Bump `modules/iptables/manifest.yml#version` and `modules/wireguard/manifest.yml#version` — module content changes are version bumps, not changesets
- [ ] 12.4 **Three delivery paths, all required.** `@celilo/capabilities` → npm **and republish every consuming module** (a module runs the capability code it bundles, ISS-0104). The modules → registry → `module update`. `@celilo/cli` → `.deb` → apt on celilo-mgr. Ship two of three and classification disagrees with itself across the fleet — the exact failure this change removes
- [ ] 12.5 **Dry-run converge against the live fleet and read the output** before deploying anything. `config.dryRun` already runs the checks

## 13. The live fleet — ordered, and the order is the safety

Every step below is the operator's to run. Step 13.4 can sever the operator's only path in; do not run it holding the VPN as your only way to the box.

- [ ] 13.1 Deploy with `interface_policy: report` (the default) and read the classification. Expect exactly one alien: `wg0` at `10.255.255.1`
- [ ] 13.2 Deploy `wireguard` (`wireguard-module` §8.1), which declares `network.control-plane-vpn.subnet`
- [ ] 13.3 Re-answer the firewall's zone interview so the leg is `zone.control-plane-vpn.ip`, not `zone_ip_external` (`firewall-converge-safety` §7.11 owns that rename; this change only depends on it)
- [ ] 13.4 Confirm the classification reports **zero** alien interfaces. Only then enable enforcement, and only with a console or LAN path available
- [ ] 13.5 Verify by real signal, not by the converge's verdict: reach a service in a segmented zone over the VPN, and SSH from the control plane into a box in each managed zone
