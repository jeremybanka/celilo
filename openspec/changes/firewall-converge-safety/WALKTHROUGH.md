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
| address | `192.168.0.1` | `192.168.0.254` (its LAN leg) |
| zone | `internal` | provides `dmz` / `app` / `secure` |
| owns | the WAN + `192.168.0.0/24` | `10.0.10.0/24`, `10.0.20.0/24`, `10.0.30.0/24`, natIp `192.168.0.253` |

Also on the fleet: celilo's control plane `10.0.120.0/24` (celilo-mgr, running
the `celilo-mgmt` module), and an admin VPN on `10.255.255.0/24`.

The two firewalls sit **on the same LAN**. greenwave is the only box with a
public address.

### The single fact everything follows from

`detectExternalInterface` (`modules/iptables/scripts/firewall-functions.ts`)
scans `ip -o addr show scope global` and returns the first **non-private**
address. The celilo firewall's addresses are `192.168.0.254`, `10.0.10.1`,
`10.0.20.1`, `10.0.30.1`, `10.255.255.1` — every one of them RFC1918.

So it returns **`null`**, in production, every time, correctly. Meanwhile
`detectEgressIface` reads `ip route show default` → `default via 192.168.0.1 dev
<lan leg>` and returns that interface.

`externalIface = null`, `egressIface = <the LAN leg>`. The renderer keyed
*permission* on the second and *translation* on the first.

## Story 1 — before the fix, the fleet goes dark

Gerald's fleet is healthy. `lunacycle` is deployed and serving at
`lunacycle.gerald.com` behind caddy.

**First, what does not happen.** Deploying `lunacycle` never converges the
firewall. `modules/caddy/scripts/reconcile-routes.ts` contains no
`exposeService` call — a module that only registers a web route writes a
`web_routes` row, emits `public_web.routes_changed`, and caddy re-renders its
Caddyfile. lunacycle is never the trigger. It is the casualty.

The trigger is any module whose install exposes a **port**: `caddy` (80/443),
`forgejo` (SSH 2222), `technitium`/`knot` (53), `authentik`, `wireguard`. Say
Gerald adds a second hostname and runs `celilo module deploy caddy`.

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
-A PREROUTING -d 192.168.0.253 -p tcp --dport 443 -j DNAT --to-destination 10.0.10.x:443
COMMIT
*filter
:FORWARD DROP [0:0]
-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT
-A FORWARD -o vlan192 -j ACCEPT          ← permission, keyed on egressIface
…                                        ← and NO POSTROUTING MASQUERADE at all,
COMMIT                                     because that was keyed on externalIface
```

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
2. FORWARD: permitted out the LAN leg ✅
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

## Story 2 — after the fix, the ordinary case

Same deploy, same first line. **`exposeService` → `convergeNow()` → `converge()`
still happen exactly as before** — nothing about the entry path changes. What
changes is what `converge()` does between rendering and applying:

1. `renderRuleset(...)` — now emits, alongside the permission:

   ```
   -A POSTROUTING -s 10.0.10.0/24    -o vlan192 -j MASQUERADE   # dmz
   -A POSTROUTING -s 10.0.20.0/24    -o vlan192 -j MASQUERADE   # app
   -A POSTROUTING -s 10.0.30.0/24    -o vlan192 -j MASQUERADE   # secure
   -A POSTROUTING -s 10.0.120.0/24   -o vlan192 -j MASQUERADE   # control plane
   -A POSTROUTING -s 10.255.255.0/24 -o vlan192 -j MASQUERADE   # admin VPN †
   ```

   († only once `wireguard` has registered that subnet — see D7.)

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
  un-SNAT'd sources and never be answered, by the internet OR by a host on the LAN.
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
