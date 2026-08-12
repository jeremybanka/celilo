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

- **the `external` placement zone** — cloud/VPS-hosted systems (today, only the DigitalOcean service places there),
- **the WAN edge** — the interface facing the internet,
- **"none of the above"** — which today is *spelled* `external` and is the actual answer for three of those five.

`NetworkInterface.zone` is already typed `NetworkZone | 'unknown'`. Nothing can ever produce `'unknown'`, because the fallback claims `external` instead. The slot for the honest answer exists and is unreachable.

Three consequences follow, all verified in the code:

1. **`parseExternalInterface` returns the first non-private address, silently.** A firewall with two public addresses picks one by interface order, with no warning and no way to designate.
2. **Carrier-grade NAT (`100.64.0.0/10`) is treated as publicly routable.** A CGNAT address cannot tell you your real external address — it is the carrier's, shared with other subscribers. celilo returns it from `exposeService` and publishes it via `registerHost`, so public DNS points at an address that is not yours. Every in-fleet check stays green, because split-horizon DNS answers the internal view. That is celilo#626's shape. `isInternalIp` documents this as deliberate, because the e2e simulator's "public internet" address `100.100.0.100` is inside that range — so the suite depends on the wrong answer, which is why no green run has ever caught it.
3. **A firewall holds addresses for zones nobody told celilo about.** `deployFirewall` wires fw-main to `internal`/`dmz`/`app`/`secure` unconditionally while `caddy-uninstall` and ~20 other e2e call sites declare `['dmz']`. The app and secure legs are real, routed, and undeclared. Those are exactly the interfaces the operator means by *alien*.

An undeclared interface on a firewall is not a cosmetic labelling problem. The firewall holds an address on a segment celilo cannot describe, cannot reason about, and does not defend — and `renderRuleset` leaves `:INPUT ACCEPT`, so every service on the firewall host is reachable from that segment.

## What Changes

**One classifier, asking one question at a time.**

- **A predicate about the address alone**, no celilo state: `isPubliclyRoutable(ip)`. False for RFC 1918, RFC 6598 carrier-grade NAT, loopback, link-local, multicast and reserved space; true for everything else that parses.
- **A role for each interface**, given celilo's declarations: `zone | acknowledged | external | alien`, resolved in that order.

Both live in `@celilo/capabilities`, the one package the backend and the `iptables` module already depend on, so they cannot drift again.

- **`alien` becomes expressible.** `detectZoneFromIp` returns `'unknown'` instead of claiming `external`, filling the type slot that already exists. `machine add` reports roles, not the overloaded word.
- **celilo never classifies an interface it depends on as alien.** The default-route interface and the one holding `firewall_ip` are self-acknowledged — killing your own uplink or management path is never the intent. Reported as self-acknowledged and undeclared: a warning, not a refusal, because refusing would block every deploy on that firewall while the interface goes right on working.
- **A carrier-NAT address is never selected as the external edge**, so the existing upstream-delegation path takes over — which is already how production works (celilo's firewall has five RFC1918 legs, reports no edge, and delegates to greenwave on every deploy). No new class, no new role, no new finding. When there is no upstream to delegate to, `exposeService` already fails; the message gains the reason, because "no external interface found" does not obviously mean "your uplink holds `100.83.4.17`".
- **An ambiguous external edge is refused, not guessed.** More than one `external` interface with no designation is a blocking converge finding naming both. Designation reuses the firewall's existing `zone.external.ip` config — no new knob.
- **A module declares the network, not the device.** `wireguard` already writes `network.control-plane-vpn.subnet`; the firewall re-scans and classifies `wg0` by subnet containment like every other leg. The firewall stays the only authority on its own interfaces — a module cannot hand celilo an allow-list entry for an interface name. One ordering rule makes it work: **declare the network before creating the interface**, a one-line move in `on_install`.
- **An alien interface is disabled** — the ruleset renders `INPUT`/`FORWARD` DROP for it (persistent, reversible, and it closes the hole a forwarding-only refusal leaves open, since FORWARD never touches traffic addressed to the firewall itself), and the link is brought down (immediate). Rules first, link second, and only after the apply succeeds.
- **Enforcement is per-firewall, off by default, and never turns itself on.** A converge in the default `report` mode classifies, reports, and changes nothing. `enforce` is reached only by an explicit operator act through the event-bus interview.
- **The e2e simulator's public edge is renumbered** from `100.100.0.0/24` (carrier-NAT space) to `203.0.113.0/24` (TEST-NET-3, RFC 5737). Only ISP equipment holds a carrier address, and in celilo's topology that boundary is `greenwave` — the simulator gave fw-main an ISP's interface, making a celilo firewall play a role it never plays in production.
- **e2e call sites declare every zone their firewall is wired for.** `deployFirewall` derives the declared zone list from the topology it actually builds, so a test cannot under-declare by omission.

## Non-goals

- **Not flipping `INPUT` to a DROP policy.** Only targeted per-interface DROP rules. Hardening the firewall host's own INPUT chain risks celilo's SSH management and stays out of scope, as `ruleset-renderer.ts` already records.
- **Not persisting link state across reboot.** After a reboot an alien link returns, and the persisted DROP rules still isolate it. Owning the box's network configuration (netplan/ifupdown) is a much larger surface.
- **Not adding interface-ownership registration to the firewall capability.** An earlier draft did; it would let any module hand celilo an allow-list entry for any interface name. Declaring the network instead keeps the firewall the only authority, and deletes a capability trio, a store and a role.
- **Not reconciling the live firewall's VPN leg onto `control-plane-vpn`.** That is `wireguard-module` §8 and `firewall-converge-safety` §7.11. This change makes the un-reconciled state visible and refuses to act on it until it is fixed — see below.
- **IPv4 only.** Every classifier in play parses dotted-quad; IPv6 is unhandled today and stays unhandled, stated rather than assumed.

## What this does on celilo-mgr's firewall, exactly

The live firewall holds five legs, every one RFC1918: `192.168.0.254` (internal), `10.0.10.1` (dmz), `10.0.20.1` (app), `10.0.30.1` (secure), and `wg0` at `10.255.255.1` — the WireGuard client subnet, stored as `zone_ip_external` because the VPN has been squatting in the `external` zone slot. `network.external.subnet` is unset. The operator reaches the entire fleet through that tunnel.

On first deploy, which is **always `report` mode**:

| leg | role | why |
|---|---|---|
| `192.168.0.254` | `zone:internal` | inside `network.internal.subnet` |
| `10.0.10.1` / `10.0.20.1` / `10.0.30.1` | `zone:dmz` / `zone:app` / `zone:secure` | declared subnets |
| `10.255.255.1` (`wg0`) | **`alien`** | no declared subnet contains it (`network.control-plane-vpn.subnet` is unset until `wireguard` deploys); it does not carry the default route, so self-acknowledgement does not reach it |
| — | no `external` role | correct: greenwave holds the WAN, and this firewall has no public leg |

**Nothing is disabled. The tunnel is untouched.** The converge reports one alien interface by name and states how to resolve it.

Turning on enforcement before that is resolved **will sever the operator's only path in**. The sequence, in order:

1. Deploy `wireguard` (`wireguard-module` §8.1), which writes `network.control-plane-vpn.subnet=10.255.255.0/24`.
2. Re-answer the firewall's zone interview so the leg is `zone.control-plane-vpn.ip`, not `zone_ip_external` (already tracked as `firewall-converge-safety` §7.11).
3. Confirm the classification report shows **zero** alien interfaces.
4. Only then `celilo firewall interface enforce`.

## Unattended converge

A converge fires from timers, the registry-poll CD, and any module deploy. Nobody need be watching. Three properties make an irreversible action acceptable under that:

- **Enforcement is never enabled by a converge.** Only by an operator act, on one named firewall, having been shown what would be disabled.
- **Under `enforce`, a newly appeared alien interface IS disabled unattended**, and that is the contract the operator opted into — an unannounced segment is the threat. Refusing instead would block every subsequent deploy on that firewall, which is a worse unattended outcome than disabling the thing the operator asked to have disabled.
- **Every disable emits a bus event and an alert**, so it is visible after the fact rather than discovered.

## Capabilities

### New Capabilities
- `firewall-interface-classification`: how celilo classifies each interface on a firewall host, what `alien` means, and what enforcement is permitted to do about it.

### Modified Capabilities
- `firewall-capability`: `exposeService` must never return an address the caller cannot be reached at, and must fail with the reason rather than returning one that will not work.

## Impact

- `packages/capabilities/src/` — the address predicate, the interface classifier, one CIDR containment function (pure). **Ships via npm AND requires republishing every consuming module** (a module runs the capability code it bundles, ISS-0104).
- `modules/iptables/scripts/` — `iptables-rules.ts` (`isInternalIp`, `parseExternalInterface` become selectors over the shared classifier), `ruleset-renderer.ts` (alien DROP lines), `ruleset-checks.ts` (new findings), `firewall-functions.ts` (converge classifies, reports, enforces). Module republish → `module update` → redeploy.
- `apps/celilo/src/services/zone-detector.ts`, `machine-detector.ts`, `cli/commands/machine-add.ts` — the honest `'unknown'`, role-based reporting. **Ships as `@celilo/cli` → `.deb` → apt**, a third delivery path.
- `modules/wireguard/scripts/on_install.ts` — declare `network.control-plane-vpn.subnet` before bringing the interface up.
- `packages/e2e/` — public-edge renumber to `203.0.113.0/24` (**requires `cele2e build-infra`**), `deployFirewall` derives its zone list from the topology.
- Three CIDR-containment implementations exist today (`zone-detector.ipInSubnet`, which mis-handles `/0`; `iptables-rules.subnetContains`; `e2e/zone-classifier.inCidr`). They collapse to one.
