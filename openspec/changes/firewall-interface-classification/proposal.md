## Why

celilo has two functions that classify a firewall's network interfaces, they disagree, and only one is right. Neither errors, because they answer different questions under the same word — `external`. This is the overload `CLAUDE.md` warns about in prose, present in code.

`machine add` labels every interface with `detectZoneFromIp`, whose no-match fallback is **`external`**. On the e2e firewall that prints four external interfaces, three of them RFC1918:

```
eth0  10.226.20.1    (external)   <- app gateway, private
eth1  10.226.10.1    (external)   <- dmz gateway, private
eth2  10.226.1.254   (internal)
eth3  100.100.0.100  (external)   <- the only one facing the simulated internet
eth4  10.226.30.1    (external)   <- secure gateway, private
```

The `iptables` module uses a different function, `parseExternalInterface`, which skips RFC1918 and picks `eth3`. Same firewall, same interfaces, two answers.

The word carries three meanings here and celilo has vocabulary for none of the distinctions:

- **the `external` placement zone** — cloud/VPS-hosted systems,
- **the WAN edge** — the interface facing the internet,
- **"none of the above"** — which today is *spelled* `external` and is the actual answer for three of those five.

`NetworkInterface.zone` is already typed `NetworkZone | 'unknown'`. Nothing can ever produce `'unknown'`, because the fallback claims `external` instead. The slot for the honest answer exists and is unreachable.

Three consequences follow, all verified in the code:

1. **`parseExternalInterface` returns the first non-private address, silently.** A firewall with two public addresses picks one by interface order, with no warning and no way to designate.
2. **CGNAT (100.64.0.0/10) is treated as public.** `isInternalIp` documents this as deliberate — the e2e simulator's "public internet" address `100.100.0.100` is inside that range, so the whole suite depends on carrier-NAT space counting as publicly routable. A real ISP handing out CGNAT produces the same false-public answer: the firewall believes it holds a direct external edge, publishes a carrier-NAT address to public DNS and DDNS, and nothing inbound ever arrives. The failure is invisible from inside the fleet.
3. **A firewall holds addresses for zones nobody told celilo about.** `deployFirewall` wires fw-main to `internal`/`dmz`/`app`/`secure` unconditionally while `caddy-uninstall` and ~20 other e2e call sites declare `['dmz']`. The app and secure legs are real, routed, and undeclared. Those are exactly the interfaces the operator means by *alien*.

An undeclared interface on a firewall is not a cosmetic labelling problem. The firewall holds an address on a segment celilo cannot describe, cannot reason about, and does not defend — and `renderRuleset` leaves `:INPUT ACCEPT`, so every service on the firewall host is reachable from that segment.

## What Changes

**One classifier, two questions, separate vocabularies.**

- **Address class** — a property of the address alone, no celilo state: `public | private | carrier | reserved | invalid`. `carrier` (RFC 6598, 100.64.0.0/10) is its own class because conflating it with `public` is defect 2.
- **Interface role** — a property of the interface given celilo's declarations: `zone | external | carrier-edge | owned | acknowledged | alien`, resolved in that order.

Both live in `@celilo/capabilities`, the one package both the backend and the `iptables` module already depend on, so the module and `machine add` cannot drift again.

- **`alien` becomes expressible.** `detectZoneFromIp` returns `'unknown'` instead of claiming `external`, filling the type slot that already exists. `machine add` reports roles, not the overloaded word.
- **A carrier-grade-NAT edge is named as such, and is never published.** It remains the egress path; it is never reported as a service's external IP. Behind CGNAT celilo says so, loudly, at converge and at `celilo audit`, instead of publishing a dead address.
- **An ambiguous external edge is refused, not guessed.** More than one `external` interface with no designation is a blocking converge finding naming both. Designation reuses the firewall's existing `zone.external.ip` config — no new knob.
- **A module can register an interface it owns**, the way it already registers a forward (`exposeService`) or a subnet (`registerTrustedSource`). `wireguard` registers `wg0`; a registered interface is declared and therefore never alien. This is what makes classification *solve* the admin-VPN case rather than collide with it.
- **An alien interface is disabled** — the ruleset renders `INPUT`/`FORWARD` DROP for it (persistent, reversible, and it closes the hole a forwarding-only refusal leaves open, since FORWARD never touches traffic addressed to the firewall itself), and the link is brought down (immediate). Rules first, link second.
- **Enforcement is per-firewall, off by default, and never turns itself on.** A converge in the default `report` mode classifies, reports, and changes nothing. `enforce` is reached only by an explicit operator act through the event-bus interview. Even under `enforce`, converge refuses rather than disabling an interface celilo can prove is load-bearing: the one holding `firewall_ip`, the default-route interface, or one inside the control-plane or a registered trusted-source subnet.
- **The e2e simulator's public edge is renumbered** from `100.100.0.0/24` (carrier-NAT space) to `203.0.113.0/24` (TEST-NET-3, RFC 5737). The simulator claims to model the public internet; it must carry a public-class address. Making CGNAT-handling configurable instead would give "what is public" two sources of truth, which is the bug this change exists to remove.
- **e2e call sites declare every zone their firewall is wired for.** `deployFirewall` derives the declared zone list from the topology it actually builds, so a test cannot under-declare by omission.

## Non-goals

- **Not flipping `INPUT` to a DROP policy.** Only targeted per-interface DROP rules. Hardening the firewall host's own INPUT chain risks celilo's SSH management and stays out of scope, as `ruleset-renderer.ts` already records.
- **Not persisting link state across reboot.** After a reboot an alien link returns, and the persisted DROP rules still isolate it. Owning the box's network configuration (netplan/ifupdown) is a much larger surface.
- **Not reconciling the live firewall's VPN leg onto `control-plane-vpn`.** That is `wireguard-module` §8 and `firewall-converge-safety` §7.11. This change makes the un-reconciled state visible and refuses to act on it until it is fixed — see below.
- **IPv4 only.** Every classifier in play parses dotted-quad; IPv6 is unhandled today and stays unhandled, stated rather than assumed.

## What this does on celilo-mgr's firewall, exactly

The live firewall holds five legs, every one RFC1918: `192.168.0.254` (internal), `10.0.10.1` (dmz), `10.0.20.1` (app), `10.0.30.1` (secure), and `wg0` at `10.255.255.1` — the WireGuard client subnet, stored as `zone_ip_external` because the VPN has been squatting in the `external` zone slot. `network.external.subnet` is unset. The operator reaches the entire fleet through that tunnel.

On first deploy, which is **always `report` mode**:

| leg | role | why |
|---|---|---|
| `192.168.0.254` | `zone:internal` | inside `network.internal.subnet` |
| `10.0.10.1` / `10.0.20.1` / `10.0.30.1` | `zone:dmz` / `zone:app` / `zone:secure` | declared subnets |
| `10.255.255.1` (`wg0`) | **`alien`** | no declared subnet contains it (`network.external.subnet` is unset); RFC1918 so not `external`; `wireguard` is not deployed so nothing owns it |
| — | no `external` role | correct: greenwave holds the WAN, and this firewall has no public leg |

**Nothing is disabled. The tunnel is untouched.** The converge reports one alien interface by name and states the two ways to resolve it.

Turning on enforcement before that is resolved **will sever the operator's only path in**. The sequence, in order:

1. Deploy `wireguard` (`wireguard-module` §8.1), which registers `wg0` as an owned interface and writes `network.control-plane-vpn.subnet=10.255.255.0/24`.
2. Re-answer the firewall's zone interview so the leg is `zone.control-plane-vpn.ip`, not `zone_ip_external` (already tracked as `firewall-converge-safety` §7.11).
3. Confirm the classification report shows **zero** alien interfaces.
4. Only then `celilo firewall interface enforce`.

After step 1, `wg0` is declared twice over — by ownership and by zone containment — and the interface registration is what covers an interface with no celilo zone at all.

## Unattended converge

A converge fires from timers, the registry-poll CD, and any module deploy. Nobody need be watching. Three properties make an irreversible action acceptable under that:

- **Enforcement is never enabled by a converge.** Only by an operator act, on one named firewall, having been shown what would be disabled.
- **Under `enforce`, a newly appeared alien interface IS disabled unattended**, and that is the contract the operator opted into — an unannounced segment is the threat. Refusing instead would block every subsequent deploy on that firewall, which is a worse unattended outcome than disabling the thing the operator asked to have disabled.
- **Every disable emits a bus event and an alert**, so it is visible after the fact rather than discovered.

## Capabilities

### New Capabilities
- `firewall-interface-classification`: how celilo classifies each interface on a firewall host, what `alien` means, and what enforcement is permitted to do about it.

### Modified Capabilities
- `firewall-capability`: a module may register an interface it owns, mirroring the trusted-source trio — optional method, undefined when unsupported, silent no-op prohibited.

## Impact

- `packages/capabilities/src/` — new address/interface classification (pure), the owned-interface contract and store. **Ships via npm AND requires republishing every consuming module** (a module runs the capability code it bundles, ISS-0104).
- `modules/iptables/scripts/` — `iptables-rules.ts` (`isInternalIp`, `parseExternalInterface` become selectors over the shared classifier), `ruleset-renderer.ts` (alien DROP lines), `ruleset-checks.ts` (new findings), `firewall-functions.ts` (converge classifies, reports, enforces). Module republish → `module update` → redeploy.
- `apps/celilo/src/services/zone-detector.ts`, `machine-detector.ts`, `cli/commands/machine-add.ts` — the honest `'unknown'`, role-based reporting. **Ships as `@celilo/cli` → `.deb` → apt**, a third delivery path.
- `modules/wireguard/scripts/on_install.ts` / `on_uninstall.ts` — register/withdraw `wg0`.
- `packages/e2e/` — public-edge renumber to `203.0.113.0/24` (**requires `cele2e build-infra`**), `deployFirewall` derives its zone list from the topology.
- Three CIDR-containment implementations exist today (`zone-detector.ipInSubnet`, which mis-handles `/0`; `iptables-rules.subnetContains`; `e2e/zone-classifier.inCidr`). They collapse to one.
