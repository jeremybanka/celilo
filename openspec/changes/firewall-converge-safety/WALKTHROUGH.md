# What actually happens, step by step

The proposal and design state the defect and the decisions. This states the
mechanism — what runs, in what order, and where control leaves the rails — on the
real production topology, so a reader can check the claims against the code
rather than take them on trust.

Every address here is read from the live fleet (`celilo module show-config
iptables`, `celilo system config get network.<zone>.subnet`, `celilo module where
celilo-mgmt`), not invented.

## The topology

| | greenwave | the celilo `iptables` firewall |
|---|---|---|
| address | `192.168.0.1` | `192.168.0.254` (its `internal` leg) |
| zone | `internal` | fronts every segmented network below |
| owns | the WAN + `192.168.0.0/24` | natIp `192.168.0.253`, and the legs listed next |

The networks that firewall manages, with the leg it holds on each:

| network | subnet | its leg |
|---|---|---|
| `dmz` | `10.0.10.0/24` | `10.0.10.1` |
| `app` | `10.0.20.0/24` | `10.0.20.1` |
| `secure` | `10.0.30.0/24` | `10.0.30.1` |
| `secure-mgmt` (celilo's control plane, where celilo-mgr runs) | `10.0.120.0/24` | see note |
| `control-plane-vpn` (administrative remote access, once `wireguard` owns it) | `10.255.255.0/24` | `10.255.255.1` |

Both firewalls sit on the **`internal`** network. greenwave is the only box with
a public address.

> **A config gap this change closes.** The iptables module's `zones` option list
> was a hand-maintained copy of `NETWORK_ZONES` that had dropped `secure-mgmt`
> and `external`, so an operator could not declare — through the supported
> surface — that the firewall holds a leg on celilo's own control plane. It does.
> The list now covers every zone, and
> `test-integration/module/zone-options-cover-network-zones.test.ts` fails if the
> two ever diverge again (see D8; this was the fourth hand-maintained copy of the
> zone list in this repo).
>
> The live fleet still carries the VPN leg as `zone_ip_external`. Under D8 that
> is `zone_ip_control-plane-vpn` — a config rename to do WITH the rollout, not
> ahead of it.
>
> Note also that the control plane's subnet reaches the renderer through
> `controlPlaneSubnet`, derived from where `celilo-mgmt` is *deployed*, rather
> than from the firewall's zone list. So the rule was emitted correctly even
> while the zone list was wrong — correct by a different route than a reader
> would assume, and worth knowing before someone "simplifies" it.

### The single fact everything follows from

`detectExternalInterface` (`modules/iptables/scripts/firewall-functions.ts`)
scans `ip -o addr show scope global` and returns the first **non-private**
address. The celilo firewall's addresses are `192.168.0.254`, `10.0.10.1`,
`10.0.20.1`, `10.0.30.1`, `10.255.255.1` — every one of them RFC1918.

So it returns **`null`**, in production, every time, correctly. Meanwhile
`detectEgressIface` reads `ip route show default` → `default via 192.168.0.1 dev
<its internal leg>` and returns that interface.

`externalIface = null`, `egressIface = <its internal leg>`. The renderer keyed
*permission* on the second and *translation* on the first.

## Story 1 — before the fix, the fleet goes dark

Gerald's fleet has been healthy for months. caddy is deployed with `:80`/`:443`
exposed, and `lunacycle` serves at `lunacycle.gerald.com` behind it, reachable
from the internet.

For all of those months, celilo installed firewall rules **incrementally** —
`iptables -A` guarded by check-then-add, with `unexposeService` deleting by
guessing rule shapes. The `MASQUERADE` that makes zone egress work has been on
the box the whole time, put there at boot or by hand, and celilo has never
touched it. caddy exposed its ports correctly, many times over. Nothing has ever
gone wrong, and nothing about the firewall is misconfigured.

Then Gerald updates celilo. The firewall module now uses the **converge model**:
render the COMPLETE ruleset, apply it atomically with `iptables-restore`,
`:FORWARD DROP` by default. Nothing about the box changes — what changes is who
authors its rules. From this moment the renderer's output *is* the firewall.

Gerald changes caddy's `acme_email` and runs `celilo module deploy caddy`. He
adds no port and no service; this is a redeploy of something already working.

`modules/caddy/scripts/setup-network.ts`, `on_install`:

### Step 1 — the converge (line 205)

```ts
await capabilities.firewall.exposeService({
  internalIp: <caddy's dmz IP>, ports: [80, 443], protocol: 'TCP',
})
```

→ iptables module: `store.add(...)` → `convergeNow()` → `converge()` →
`renderRuleset(...)` → `applyRenderedConfig(...)`.

The rendered file contains:

```
*nat
:PREROUTING ACCEPT [0:0]
:POSTROUTING ACCEPT [0:0]
-A PREROUTING -d 192.168.0.253 -p tcp --dport 443 -j DNAT --to-destination CADDY_DMZ_IP:443
COMMIT
*filter
:FORWARD DROP [0:0]
-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT
-A FORWARD -o vlan192 -j ACCEPT          ← permission, keyed on egressIface
…                                        ← and NO POSTROUTING MASQUERADE at all,
COMMIT                                     because that was keyed on externalIface
```

`CADDY_DMZ_IP` is the one value here I have not read off the fleet — the real
file carries caddy's actual `dmz` address, a literal like the others. It is
written as a name rather than a plausible-looking number so nobody mistakes an
invented address for a recorded one.

**Why `iptables-restore --test` passes.** It answers *"would this load?"* — are
the chains declared, the matches and targets real, the syntax well-formed. Every
line above is valid. The defect is an **absence**, and an absent rule is not a
syntax error; an empty POSTROUTING chain is entirely legal and plenty of correct
firewalls have one. `--test` has no idea what this fleet needs, so it cannot
object. It exits 0.

**Why `applyRenderedConfig` doesn't save him.** It doesn't author the config, it
transports one: back up → write → validate → apply → **roll back on failure**.
Its rollback fires on a non-zero exit. Nothing exited non-zero. Validate passed,
`iptables-restore < rules.v4` succeeded, so the guard had no reason to fire and
the backup was discarded.

**Why the fleet dies at that instant.** `iptables-restore` replaces the *entire*
table in one atomic transaction. The old table held the translation — hand-added
during earlier recovery, or installed at boot. The new one does not. Nothing was
"deleted" in a way anything could complain about; the new table simply never
contained it.

From that moment, a packet from any zone:

1. leaves e.g. `10.0.10.x` → gateway `10.0.10.1` (the firewall's dmz leg)
2. FORWARD: permitted out its `internal` leg ✅
3. POSTROUTING: no rule matches → source **stays `10.0.10.x`**
4. arrives at greenwave, whose NAT covers `192.168.0.0/24` and which has no route
   to `10.0.0.0/8` — it does not know that network lives behind `192.168.0.254`

Permitted to leave, never made answerable. Existing connections limp on for a
few seconds on their established conntrack NAT bindings, which is why this reads
as a delay before it reads as an outage.

Gerald sees a tick. The deploy continues.

### Step 2 — the symptom, in the wrong place (line 224)

The next statement in the same hook is
`capabilities.dns_registrar.registerHost({ fqdn })` — an HTTPS call to the
registrar's DDNS endpoint from celilo-mgr, whose packets now leave
`10.0.120.10` un-SNAT'd. It hangs and times out.

### Steps 3–4 — the cascade

The timeout is rethrown as `DNS registration failed for …` (line 240), so the
hook aborts **before** `reconcileCaddyfile()` at line 287 — the call that
replaces caddy's minimal `:80` bootstrap config with the real one listing every
hostname. Caddy stays on the bootstrap config.

Gerald's error message says *DNS registration failed*. Nothing mentions the
firewall. `lunacycle`, which he never touched, is dark, along with the git forge,
the apt repo and the websites — caddy no longer has a vhost for any of them. And
celilo-mgr cannot reach the firewall to fix it.

**Note what caddy is here.** It is both the **trigger** and a **casualty**, in
that order, within a single hook. Step 1 converged and killed egress; step 2 then
failed *because of step 1*, three lines later in the same function, and the abort
stranded caddy on its bootstrap config. Nothing else had to deploy, and no second
module was involved. One redeploy of one already-working module did all of it.

That is why "which module breaks it" is the wrong question. Any of them, once;
and the one that does it is also the first thing to break.

## So when exactly does it break — generalising from Gerald

The intuitive answers are all wrong, and worth naming so nobody plans a rollout
around one. It is **not** "the second module", **not** "the one after caddy", and
**not** a function of how many services are deployed.

It is temporal: **the first converge after celilo started rendering the whole
table.** Whichever module gets there first is the one that takes the fleet down.
In the incident it was a `module deploy caddy`; it could as easily have been
`forgejo`, `technitium` or `wireguard`.

Two things about the trigger surprise people:

**A redeploy is enough.** `exposeService` upserts each port into the store and
then calls `convergeNow()` **unconditionally** — it does not compare the port set
first. So a redeploy of a module whose ports have not changed still re-renders
and re-applies the entire table. "caddy already exposed 80/443, so redeploying it
does no firewall work" is false, and it is precisely why Gerald's `acme_email`
edit was sufficient.

**Registering a web route is not enough.** `modules/caddy/scripts/reconcile-routes.ts`
contains no `exposeService` call: a route registration writes a `web_routes` row,
emits `public_web.routes_changed`, and caddy re-renders its Caddyfile. No
converge. `lunacycle` is fronted on caddy's already-exposed `:443` and routed by
hostname, so it needs no firewall rule of its own — it is fully internet-reachable
and causes no firewall work whatsoever. Adding a second or third web app never
triggers this either.

`lunacycle` is the **casualty**, never the cause.

## Story 2 — after the fix, the ordinary case

Same redeploy, same first line. **`exposeService` → `convergeNow()` → `converge()`
still happen exactly as before**, and the whole table is still re-rendered and
re-applied — nothing about the entry path or the converge model changes. What
changes is what `converge()` does between rendering and applying:

1. `renderRuleset(...)` — now emits, alongside the permission:

   ```
   -A POSTROUTING -s 10.0.10.0/24    -o vlan192 -j MASQUERADE   # dmz
   -A POSTROUTING -s 10.0.20.0/24    -o vlan192 -j MASQUERADE   # app
   -A POSTROUTING -s 10.0.30.0/24    -o vlan192 -j MASQUERADE   # secure
   -A POSTROUTING -s 10.0.120.0/24   -o vlan192 -j MASQUERADE   # control plane
   -A POSTROUTING -s 10.255.255.0/24 -o vlan192 -j MASQUERADE   # control-plane VPN †
   ```

   († once `wireguard` deploys: it writes `network.control-plane-vpn.subnet`,
   which activates the zone — see D7/D8.)

   `192.168.0.0/24` is absent, and not because anything said to omit it: the
   renderer is handed every zone subnet and drops whichever one CONTAINS the
   egress interface's address (`192.168.0.254`).

2. `checkRenderedSet(ruleset, state)` — compares the rendered text against
   `subnetsNeedingTranslation(state)`. Every network covered → no findings.

3. `diffAgainstBox(...)` — reads `rules.v4`, `rules.v4.celilo-prev` and the live
   table in one round trip. Removals are all rules celilo itself last rendered →
   attributable → no refusal.

4. `applyRenderedConfig(...)` — as before.

Egress survives. Step 2's DDNS call succeeds, step 4 writes the real Caddyfile,
ACME issues, and `lunacycle` serves throughout without noticing.

## Story 3 — after the fix, when something is wrong

The check exists for the case where the renderer and the fleet's needs have
drifted apart. The most likely real occasion is the one immediately ahead.

Gerald deploys `wireguard` to bring the hand-built admin tunnel under celilo.
Its `on_install` calls `registerTrustedSource({ subnet: '10.255.255.0/24' })`,
which writes to the trusted-source registry and converges.

Now suppose the renderer's translated set had stayed scoped to the data-plane
tiers (the pre-D7 behaviour, or a later refactor that "simplifies" it back).
`state` knows `10.255.255.0/24` — it is a registered trusted source — and the
rendered text has no rule for it. So `checkRenderedSet` returns an `error`
finding, and `converge()` throws at
`modules/iptables/scripts/firewall-functions.ts:302`:

```
Firewall converge REFUSED for 192.168.0.254 — the rendered ruleset was not applied.
  [egress-without-translation] Egress is permitted out vlan192 for 10.255.255.0/24
  but no POSTROUTING translation covers them — their traffic would leave with
  un-SNAT'd sources and never be answered by the internet, or by a LAN host when
  policy explicitly permits that LAN flow.
```

That propagates `converge()` → `convergeNow()` → `registerTrustedSource()` → the
wireguard hook → the deploy fails.

Three things differ from Story 1:

- the message names **the firewall and the subnet**, not a downstream symptom;
- `iptables-restore` was **never called**, so the working ruleset is still live —
  lunacycle still serving, celilo-mgr still able to reach every zone;
- Gerald has a **broken deploy instead of a broken fleet**, which is a bad
  afternoon rather than a recovery over an out-of-band VPN.

The same shape covers the operator-driven cases: a `firewall.trusted_subnets`
override naming a partner network, or a newly provided zone — anything the
registry knows about but the render does not cover.

## What this cannot catch

The check compares the render against **what the registry knows**. A network
behind the firewall that appears in no zone subnet, no trusted-source
registration and no control-plane derivation is invisible to both the renderer
and the check.

That is exactly the admin VPN's status today: `network.external.subnet` is not
set, and `wireguard` has not been deployed, so `10.255.255.0/24` is translated by
neither. Its reach is currently held up by the hand-added rules `fw-keeper.sh`
re-asserts — which is why converging this firewall before wireguard registers
that subnet would take the VPN's LAN reach with it. Ordering matters; see tasks
7.5/7.6 and design D7.
