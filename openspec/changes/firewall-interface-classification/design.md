# Design

## D1. Two questions, two vocabularies

The defect is not that a classifier is wrong. It is that one word answers two questions, so neither answer can be checked.

**Q1 — what kind of address is this?** A property of the address alone. No celilo state, no DB read, pure.

```
ADDRESS_CLASS = 'public' | 'private' | 'carrier' | 'reserved' | 'invalid'
```

| class | ranges |
|---|---|
| `private` | RFC 1918 — `10/8`, `172.16/12`, `192.168/16` |
| `carrier` | RFC 6598 — `100.64.0.0/10` |
| `reserved` | `0/8`, `127/8`, `169.254/16`, `224/4`, `240/4` |
| `public` | everything else that parses |
| `invalid` | does not parse as dotted-quad IPv4 |

`carrier` is its own class, not a flavour of `private` and not a flavour of `public`, because both conflations produce a live bug. Called `private`, a firewall behind CGNAT loses its egress path. Called `public` — today's behaviour — it publishes a carrier-NAT address to DNS and nothing inbound arrives.

The RFC 5737 documentation ranges (`192.0.2/24`, `198.51.100/24`, `203.0.113/24`) are deliberately **`public`**. They are globally-routable-shaped unicast that happens to be unallocated, which is exactly why they are the right choice for a simulator (D6).

**Q2 — what role does this interface play on THIS firewall?** A property of the interface given celilo's declarations.

```
INTERFACE_ROLE = 'zone' | 'external' | 'carrier-edge' | 'owned' | 'acknowledged' | 'alien'
```

Resolved in this order, first match wins. The order is the design:

1. **`owned`** — a module registered this interface by name (D3). Highest, because a module that owns a device knows more than any address heuristic can infer, and because an owned interface may hold an address in no celilo subnet at all.
2. **`zone`** — the address is inside `network.<z>.subnet` for a zone in this firewall's declared `zones` list. This is the normal case for every leg of a segmenting firewall.
3. **`acknowledged`** — the operator said explicitly: leave this one alone (D5).
4. **`external`** — address class is `public`. The WAN edge.
5. **`carrier-edge`** — address class is `carrier`. An upstream-provided edge that is *not* a true external edge.
6. **`alien`** — everything else. A private address in no declared zone; a reserved address; anything unaccounted for.

`external` sits **below** `zone` because a zone leg with a public address is a zone leg, not the WAN edge. `carrier-edge` sits below `external` so that a box holding both a real public address and a CGNAT address designates the public one, which is the correct edge.

Both functions live in `@celilo/capabilities` — the one package the backend and the `iptables` module both already depend on. Putting them anywhere else recreates the drift this change exists to remove.

## D2. A carrier-grade-NAT edge is an edge, but never a publishable one

The tempting reading of defect 3 is "CGNAT should be private, so the interface is alien and gets shut off." That is catastrophic and wrong: for a home operator behind CGNAT, that interface is the entire internet connection.

The real defect is narrower. Behind CGNAT you **have** an egress path and you **cannot** be reached at your own address; the carrier's NAT is in the way. So:

- `carrier-edge` behaves as `external` for egress: it is a legitimate default route, it is MASQUERADE'd, it is never alien.
- `carrier-edge` is **never** returned as the external edge. `exposeService`'s `externalIp`, the DDNS `registerHost({ip})` value, and any public A record must never carry it.
- With no `external` interface, the firewall reports **no external edge** — which is already a first-class, correct state (production's celilo firewall is exactly this: five RFC1918 legs, `parseExternalInterface` returns `null`, greenwave holds the WAN, and exposure delegates upstream).
- Behind CGNAT with no upstream celilo can drive, the honest outcome is a **finding**, not a guess: *this firewall's only edge is carrier-grade NAT; inbound exposure from here is not possible.* Reported at converge and at `celilo audit`.

That finding is the whole value. Today celilo publishes a dead address and every in-fleet check stays green — the same shape as the `dns_registrations` incident (celilo#626), where split-horizon DNS answered from the internal view while five public names were dark.

## D3. Interface ownership is a capability contract, registered by name

Mirrors the trusted-source trio exactly, because the failure mode is the same one and the shape is already proven:

```ts
export interface OwnedInterface {
  /** Interface name on the firewall host, e.g. `wg0`. */
  name: string;
  description: string;
  /** Stamped by the store — never supplied by the provider. */
  registeredBy: string;
}

registerOwnedInterface?(request: { name: string; description: string }): Promise<void>;
withdrawOwnedInterface?(name: string): Promise<void>;
listOwnedInterfaces?(): Promise<OwnedInterface[]>;
```

Plus `supportsOwnedInterfaces()` / `requireOwnedInterfaces()`, same shape as their trusted-source siblings.

**By name, not by subnet — and that does not contradict the trusted-source rule.** `TrustedSource` documents "trust is by SUBNET, never by interface", and that is right: *trust* is a statement about who may reach what, and a subnet is the portable way to say it. *Ownership* is a statement about a device — "this tunnel is mine, I created it, do not touch it" — and a device has a name. A tunnel's address may not exist yet when it is registered, and may change; the device is the stable identity.

Three constraints carried over verbatim, each earned:

- **Optional method; a provider that cannot support it leaves it undefined.** `greenwave` drives a vendor web UI and cannot.
- **A silent no-op is PROHIBITED.** Here the consequence is worse than in the trusted-source case: a discarded registration means celilo shuts down the registering module's own interface.
- **The store is read FRESH at converge time**, never snapshotted when the capability is built. That precise bug already shipped once — `wireguard`'s `on_uninstall` withdrew its trusted source, logged success, and the reach was re-rendered anyway from a stale load-time snapshot, so the set could grow but never shrink (`wireguard-module` §7.9, defect 2).

An owned interface that is registered but absent from the box is a **warning**, not an error: the module may not have created it yet, and refusing a converge over it would deadlock the deploy that creates it.

## D4. Classification is recomputed; authorization is persisted

The operator asked which. Neither horn: they are different kinds of thing.

**Recomputed every converge:** the classification itself. It is derived from declarations plus the live interface table, and both change — declare a zone, deploy a module, add a NIC. A persisted classification is a cached copy of a fact, and it will be wrong the moment either input moves. The codebase already made this call twice for the same reason: `egressIp` is read off the box rather than configured because "a configured copy of a fact is a copy that can be wrong", and `frontedSubnets` is derived from `NETWORK_ZONES` rather than a hand-maintained list, after four separate copies of that list drifted.

**Persisted:** the declarations and the authorization only.

| persisted | where | kind |
|---|---|---|
| the firewall's `zones` list and `zone.<z>.ip` | module config | operator declaration |
| `network.<z>.subnet` | system config | operator declaration |
| owned-interface registrations | new store, sibling of `TrustedSourceStore` | module declaration |
| operator acknowledgements | new store | operator declaration |
| the enforcement gate | firewall module config | operator authorization |

The risk the operator named — "a recomputed one can flip under you" — is real and is not fixed by persisting. Persisting only delays the flip and hides the cause. It is addressed by the enforcement gate (D5), the refusal floor, and alerting on every disable: a flip is either a change in declarations, which is an operator act, or a change on the box, which is precisely the thing worth catching.

## D5. Enforcement: two states, an explicit act, and a floor

**Two states, per firewall**, stored as `interface_policy` in the firewall module's config:

- **`report`** (default, and the value on first deploy of any firewall) — classify, report, change nothing.
- **`enforce`** — alien interfaces are disabled on every converge.

`report → enforce` is reached **only** by `celilo firewall interface enforce <firewall>`, which prints the current classification, asks through the **event-bus interview** (never a direct CLI prompt — new interactive decisions are bus questions, so this is answerable headlessly, by `celilo events reply`, or by an automated policy), and persists. **No converge ever flips it.**

**The refusal floor.** Even under `enforce`, converge REFUSES — a blocking finding, nothing applied — if the alien set contains any interface celilo can *prove* is load-bearing:

- the interface holding `firewall_ip`, celilo's own management path to this box;
- the default-route interface (`detectEgressIface`), whose loss takes out egress for everything behind the firewall;
- an interface whose address is inside `controlPlaneSubnet` or any registered trusted-source subnet.

It refuses rather than skipping those and enforcing the rest, because a partial enforcement is a policy the operator did not choose. The refusal names the interface and the two ways out (declare it, or acknowledge it).

**And an honest limit.** The floor only covers what celilo can prove. The live celilo-mgr case is the counterexample that matters: `wg0` at `10.255.255.1` is the operator's only path in, and celilo has no way to know that — `network.external.subnet` is unset, nothing owns the interface, no registered trusted source covers it. The floor would not save it. What saves it is that enforcement is off by default and enabling it shows you the list first. That is the actual protection; the floor is defence in depth, not a guarantee.

**Acknowledgement** is the escape hatch: `celilo firewall interface acknowledge <firewall> <iface> --reason "..."`. Persisted with the reason, listed in `celilo audit`, withdrawable. It exists so that "I know what this is and celilo doesn't" is expressible without either declaring a fictitious zone or leaving enforcement off entirely.

## D6. Disable means DROP plus link-down, in that order

The operator overruled a forwarding-only refusal, correctly: `FORWARD` never sees traffic addressed to the firewall itself, and `renderRuleset` leaves `:INPUT ACCEPT`, so an interface that is up but not forwarding still terminates connections to every service on the firewall host. If a segment is untrusted, holding an address on it *is* the exposure.

Two mechanisms, layered, because they have different persistence:

1. **Rendered into the ruleset** — `-A INPUT -i <alien> -j DROP`, `-A FORWARD -i <alien> -j DROP`, `-A FORWARD -o <alien> -j DROP`. Persistent (writing `rules.v4` *is* the reboot-persistence), reversible, diffable, and visible in the artifact an operator reads. Note this hardens INPUT **per-interface** without flipping the INPUT policy — the risk `ruleset-renderer.ts` already declines to take.
2. **Applied at runtime** — `ip link set <iface> down`. Immediate, and the only thing that actually removes the address from the segment. Same class of runtime state as `ensureIpAssigned`, which is explicitly not reboot-persistent.

**Order is load-bearing: rules first, link second**, and the link step runs only after `applyRenderedConfig` reports success. Bringing the link down before the ruleset is in place opens a window with neither protection nor connectivity; and if the apply validates badly and rolls back, no link has been touched.

**The ceiling, stated:** after a reboot the link comes back up, and the persisted DROP rules still isolate it — fail-safe, not fail-open. Making link-down survive a reboot means owning the box's network configuration (netplan/ifupdown), which is a far larger surface than this change should take.

## D7. The simulator's public edge is renumbered, not the classifier made configurable

`isInternalIp` documents CGNAT-as-public as deliberate, and it is load-bearing for the whole e2e suite: `100.100.0.100` is the simulated internet edge. Tighten the classifier naively and `caddy-direct-internet` and its neighbours break.

Two ways out. **Renumber the simulator to `203.0.113.0/24` (TEST-NET-3, RFC 5737).**

- The simulator's own charter says public networks carry public addresses — *"Public IPs only on `internet-external`/`isp-external` networks"*, and *"any container on them that holds a private IP is a model violation."* CGNAT space is neither public nor RFC1918; it is the carrier's private range. Claiming it as the public internet is a simulation leak of exactly the family that rule forbids, and the e2e's own `zone-classifier.ts` already documents the exemption it had to carve to keep it working.
- The alternative — a configurable CGNAT policy — gives "what counts as public" two sources of truth. This repo has been bitten by that shape at least four times, all with the zone list, all found late.
- The e2e suite currently *depends on the wrong answer*, which is why defect 2 has never been caught by a green run.

Scope is bounded and mostly mechanical: `externalWanIp()` and `externalWanSubnet()` in `packages/e2e/src/types.ts` already centralise the address, with the remaining literals concentrated in `docker-compose-generator.ts` and a handful of `config/routing/*.sh` and DNS zone files. It touches `packages/e2e/config/`, so **`cele2e build-infra` is required**.

## D8. Tests declare every zone their firewall is wired for — structurally

`deployFirewall` defaults to `['dmz','app','secure']` while ~20 call sites pass `['dmz']`, and the compose generator wires fw-main to `internal`/`dmz`/`app`/`secure` **unconditionally**, regardless of what the test declared. Under this change the undeclared legs classify alien, so those tests break — and the operator's position is that this is correct.

The fix is not 20 edits. `deployFirewall` should derive the declared zone list from **the topology it actually builds**, since the compose generator is the source of truth for which NICs exist. `opts.zones` keeps its real meaning — which zones get `provided_networks` written to system config — and stops being a second, silently-wrong statement about the box's hardware.

That makes under-declaring structurally impossible rather than a discipline every future test author has to remember, and removes one more hand-maintained copy of a list something else already knows. A test that genuinely wants a firewall with fewer legs changes the topology, which is the honest way to express it.

## D9. One containment function

Three implementations exist today:

- `apps/celilo/src/services/zone-detector.ts` `ipInSubnet` — `mask = ~((1 << (32 - prefixLength)) - 1)`, which for `/0` shifts by 32 (a no-op in JS) and yields a mask matching nothing instead of everything;
- `modules/iptables/scripts/iptables-rules.ts` `subnetContains` — masks `/0` explicitly, with a comment saying why;
- `packages/e2e/src/zone-classifier.ts` `inCidr` — a third, also correct.

One implementation, in `@celilo/capabilities` beside the classifiers, and the other two deleted outright. Not aliased, not re-exported from their old homes: an old name left in place is where the next divergence hides.
