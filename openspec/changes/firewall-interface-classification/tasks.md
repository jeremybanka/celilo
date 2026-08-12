## 1. The shared classifier

Pure, no I/O, no DB — so every rule below is unit-testable without a firewall.

- [ ] 1.1 In `@celilo/capabilities`: `classifyAddress(ip) → 'public' | 'private' | 'carrier' | 'reserved' | 'invalid'` (design D1)
- [ ] 1.2 One `subnetContains(cidr, ip)` beside it, handling `/0` correctly, and **delete** `zone-detector.ipInSubnet` and `e2e/zone-classifier.inCidr` outright — no alias, no re-export from the old paths (D9, Rule 3.9)
- [ ] 1.3 `classifyInterfaces(table, declaration) → InterfaceClassification[]` resolving `owned → zone → acknowledged → external → carrier-edge → alien`, first match winning (D1)
- [ ] 1.4 `externalEdge(classifications)` returning the single `external` interface, `null` when there is none, and a distinguishable **ambiguous** result when there is more than one and none is designated
- [ ] 1.5 Unit-test each address class at its boundaries — `100.63.255.255` / `100.64.0.0` / `100.127.255.255` / `100.128.0.0` is the one that matters, and `203.0.113.1` must be `public`
- [ ] 1.6 Unit-test the resolution order directly: an interface that satisfies BOTH `owned` and `zone` resolves `owned`; one that is publicly routable AND inside a declared zone resolves `zone`
- [ ] 1.7 Unit-test the case that motivated this: five RFC1918 legs, three declared → two `zone`, three `alien`, zero `external`

## 2. Retire the two disagreeing classifiers

The point of this group is that after it, there is exactly one implementation. Delete the old names rather than leaving them to drift again.

- [ ] 2.1 `isInternalIp` and `parseExternalInterface` (`modules/iptables/scripts/iptables-rules.ts`) become thin selectors over §1 — same exported names if callers need them, but no independent range logic left inside
- [ ] 2.2 `detectZoneFromIp` returns `NetworkZone | 'unknown'`, never `'external'` on no-match. Change the RETURN TYPE first and let `tsc` enumerate the callers (Rule 3.9(a))
- [ ] 2.3 `machine add`'s *machine* zone: `unknown` + a `public` address → `external`; `unknown` + anything else → fail asking for `--zone`. A private address in no declared subnet is un-zoneable, not external
- [ ] 2.4 `machine add`'s per-interface listing prints the role vocabulary, not `(external)/(internal)`
- [ ] 2.5 `MachineRole` router detection currently filters an `'unknown'` that can never occur — re-derive it from the real classification now that `'unknown'` exists
- [ ] 2.6 Update `zone-detector.test.ts`: the case asserting a public address returns `external` stays; add the no-match-private case asserting `'unknown'`
- [ ] 2.7 **Prove the old behaviour is gone**: a test that fails against pre-change code because it asserts three RFC1918 legs are NOT `external` (Rule 7.6)

## 3. Capability contract: owned interfaces

- [ ] 3.1 `OwnedInterface` + the register/withdraw/list trio in `packages/capabilities/src/firewall.ts`, mirroring the trusted-source trio's shape (D3)
- [ ] 3.2 Optional on the interface; `supportsOwnedInterfaces()` / `requireOwnedInterfaces()` so a consumer detects the gap BEFORE relying on it
- [ ] 3.3 Document in the contract that a silent no-op is prohibited, and say why it is worse here than for trusted sources — a discarded registration means celilo shuts down the registering module's own interface
- [ ] 3.4 `OwnedInterfaceStore`, sibling of `TrustedSourceStore`; `registeredBy` stamped by the store, never by the provider
- [ ] 3.5 Implement in `iptables`; `greenwave` leaves the methods undefined
- [ ] 3.6 Wire the store into the capability-loader, and **read it fresh at converge**, not from the load-time snapshot (D3 — this is the bug that already shipped once in the trusted-source path)
- [ ] 3.7 Unit-test: register → `owned`; withdraw → not `owned`; register twice → one registration
- [ ] 3.8 Unit-test: withdraw-then-converge **inside one hook run** does not resurrect the registration. This is the regression, not a nicety
- [ ] 3.9 Unit-test: a consumer requiring registration against a provider without it fails naming provider and interface, and never reports success
- [ ] 3.10 A registered interface absent from the box → warning, not refusal

## 4. Carrier-grade NAT

- [ ] 4.1 `carrier-edge` may carry the default route and is translated like any egress interface; it is never `alien`
- [ ] 4.2 `externalEdge()` never returns a `carrier-edge`; a firewall with only one reports no external edge — the state production is already in and already handles
- [ ] 4.3 `exposeService` with only a `carrier-edge` and no upstream fails naming carrier-grade NAT, rather than returning the unreachable address
- [ ] 4.4 New converge finding + `celilo audit` line: this firewall's only edge is carrier-grade NAT, inbound exposure from here is not possible
- [ ] 4.5 Unit-test: a `100.64/10` edge yields no external edge, keeps its egress translation, and is not alien
- [ ] 4.6 Unit-test: `registerHost`-bound values never carry a carrier address

## 5. Ambiguous external edge

- [ ] 5.1 Two or more `external` interfaces with no designation → blocking finding `ambiguous-external-edge`, naming every candidate interface and address
- [ ] 5.2 Designation reads the firewall's existing `zone.external.ip` config — no new setting
- [ ] 5.3 Unit-test: two public addresses, none designated → refuse; one designated → proceed with that one; exactly one → no designation needed
- [ ] 5.4 **Prove it**: the same input silently returned the first interface before this change

## 6. Enforcement

- [ ] 6.1 `interface_policy` in the firewall module's config, `report | enforce`, defaulting to `report` (D5)
- [ ] 6.2 `celilo firewall interface list <firewall>` — the classification, on demand, with no side effects
- [ ] 6.3 `celilo firewall interface acknowledge <firewall> <iface> --reason "..."` and its withdrawal; persisted with the reason
- [ ] 6.4 `celilo firewall interface enforce <firewall>` — presents the classification and the exact set that would be disabled, then confirms via an **event-bus interview question**, never a direct CLI prompt
- [ ] 6.5 The refusal floor: refuse (apply nothing) when the alien set contains the `firewall_ip` interface, the default-route interface, or one inside the control-plane or a registered trusted-source subnet. **Refuse, do not skip-and-continue**
- [ ] 6.6 Render `-A INPUT -i <alien> -j DROP`, `-A FORWARD -i <alien> -j DROP`, `-A FORWARD -o <alien> -j DROP` — without changing the `INPUT` chain policy (D6)
- [ ] 6.7 `ip link set <iface> down`, **after** `applyRenderedConfig` reports success and never before
- [ ] 6.8 Bus event + alert on every disable, naming firewall and interface, so an unattended converge's action is visible after the fact
- [ ] 6.9 Add the CLI surface to `src/cli/completion.ts`, run `bun run test:completion`, and regenerate with `completions/install-zsh-completion.sh`
- [ ] 6.10 Unit-test the floor: each of the three protected cases refuses, and refuses *before* any other alien is disabled
- [ ] 6.11 Unit-test: `report` mode renders no DROP lines and touches no link
- [ ] 6.12 Unit-test: a failed/rolled-back apply brings no link down
- [ ] 6.13 **Prove the gate**: a converge cannot reach `enforce` without the interview being answered (Rule 7.6)

## 7. wireguard registers wg0

- [ ] 7.1 `on_install` registers the managed interface by name, and fails loudly if the provider does not support registration (mirroring its existing trusted-source behaviour)
- [ ] 7.2 `on_uninstall` withdraws it
- [ ] 7.3 `health_check` asserts the interface still classifies `owned` — the property that keeps the tunnel alive across an unrelated converge
- [ ] 7.4 Unit-test: with the module deployed, `wg0` is `owned` even before `network.control-plane-vpn.subnet` is set — ownership is what covers an interface with no celilo zone

## 8. The simulator's public edge (D7)

- [ ] 8.1 Renumber `100.100.0.0/24` → `203.0.113.0/24` (TEST-NET-3): `externalWanIp()`, `externalWanSubnet()`, `docker-compose-generator.ts`, `config/routing/*.sh`, the DNS zone templates, and the observer's public resolver
- [ ] 8.2 Delete the CGNAT carve-out in `packages/e2e/src/zone-classifier.ts` — it documented the exemption this renumber removes
- [ ] 8.3 `cele2e build-infra` **is required** — `packages/e2e/config/` changes. Say so in the PR body
- [ ] 8.4 Grep for stragglers; the literal appears in ~44 files, most of them prose and fixtures
- [ ] 8.5 Confirm the simulated internet still behaves: `caddy-direct-internet` (the test that most depends on the edge being public)

## 9. e2e declares what it wires (D8)

- [ ] 9.1 `deployFirewall` derives the declared zone list from the topology it builds, so `opts.zones` stops doubling as a claim about the box's NICs
- [ ] 9.2 `opts.zones` keeps its real meaning: which zones get `provided_networks` written to system config
- [ ] 9.3 Verify no call site needs editing after 9.1 — if any does, the derivation is incomplete
- [ ] 9.4 A test asserting the declared zone list matches the compose topology, so under-declaring cannot return

## 10. Report it where an operator looks

- [ ] 10.1 `celilo audit`: per-firewall interface classification, alien interfaces by name and address, the policy, acknowledgements with reasons, and any carrier-NAT-only edge
- [ ] 10.2 A fully declared firewall produces no interface findings
- [ ] 10.3 Update `apps/celilo/CELILO_SUBSYSTEMS.md` (the classifier, the owned-interface primitive, the `celilo firewall interface` surface) and `CELILO_CORE_MODULES.md` (`wireguard` now registers its interface)

## 11. End-to-end

Each test must be able to fail for the right reason. A test that passes against pre-change code proves nothing.

- [ ] 11.1 E2E: deploy the firewall, assert the classification names every leg with the right role and zero alien once §9 lands
- [ ] 11.2 E2E: an interface the topology wires but nothing declares classifies `alien` and is REPORTED, with nothing disabled
- [ ] 11.3 E2E: enable enforcement, converge, and assert by **real signal** — the alien segment can no longer reach a service on the firewall host, not merely that a rule string is present
- [ ] 11.4 E2E: the wireguard tunnel survives an enforcing converge driven by an unrelated module. This is the whole point of §3 and §7
- [ ] 11.5 E2E: the refusal floor — an enforcing converge that would disable the management interface refuses and applies nothing
- [ ] 11.6 E2E: the no-op property — a fully declared firewall in `report` mode renders byte-identically to before this change
- [ ] 11.7 Firewall-adjacent regressions: `iptables-deploy`, `caddy-direct-internet`, `downstream-egress-converge`, `split-horizon-views`, `wireguard-deploy`
- [ ] 11.8 `cele2e run --all` before any live rollout — the blast radius is the firewall ruleset

## 12. Ship it

- [ ] 12.1 `bunx biome check .` + `bun run check:typecheck` + `bun run check:modules` clean; affected unit tests pass
- [ ] 12.2 A changeset for the workspace packages (`@celilo/capabilities`, `@celilo/cli`, `@celilo/e2e`); `.changeset/config.json`'s `ignore` list is empty, so every one takes a normal changeset
- [ ] 12.3 Bump `modules/iptables/manifest.yml#version` and `modules/wireguard/manifest.yml#version` — module content changes are version bumps, not changesets
- [ ] 12.4 **Three delivery paths, all required.** `@celilo/capabilities` → npm **and republish every consuming module** (a module runs the capability code it bundles, ISS-0104). The modules → registry → `module update`. `@celilo/cli` → `.deb` → apt on celilo-mgr. Ship two of three and classification disagrees with itself across the fleet — the exact failure this change removes
- [ ] 12.5 **Dry-run converge against the live fleet and read the output** before deploying anything. `config.dryRun` already runs the checks

## 13. The live fleet — ordered, and the order is the safety

Every step below is the operator's to run. Step 13.4 can sever the operator's only path in; do not run it holding the VPN as your only way to the box.

- [ ] 13.1 Deploy with `interface_policy: report` (the default) and read the classification. Expect exactly one alien: `wg0` at `10.255.255.1`
- [ ] 13.2 Deploy `wireguard` (`wireguard-module` §8.1), which registers `wg0` and writes `network.control-plane-vpn.subnet`
- [ ] 13.3 Re-answer the firewall's zone interview so the leg is `zone.control-plane-vpn.ip`, not `zone_ip_external` (`firewall-converge-safety` §7.11 — that change owns the rename; this one only depends on it)
- [ ] 13.4 Confirm the classification reports **zero** alien interfaces. Only then enable enforcement, and only with a console or LAN path available
- [ ] 13.5 Verify by real signal, not by the converge's verdict: reach a service in a segmented zone over the VPN, and SSH from the control plane into a box in each managed zone
