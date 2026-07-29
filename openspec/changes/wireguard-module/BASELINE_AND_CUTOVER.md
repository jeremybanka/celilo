# Live baseline (§1) and cutover runbook (§8)

Captured read-only from `briq` (`root@192.168.0.254`) on 2026-07-28, with
`fw-keeper.sh --loop` running (pid 2443419). No writes were made.

---

## §1 Baseline

### The topology, as celilo records it

| role | value |
|---|---|
| firewall host | `briq`, 192.168.0.254 (machine pool, zone `internal`, earmarked `iptables`) |
| natIp | 192.168.0.253 |
| zone tiers | dmz `10.0.10.0/24`, app `10.0.20.0/24`, secure `10.0.30.0/24` |
| control plane | `secure-mgmt` `10.0.120.0/24` (celilo-mgr at 10.0.120.10) |
| egress iface | `vlan192` — **no external interface**; this is the downstream topology |

### §1.3 — the live WireGuard state

`wg0` **is** the admin tunnel; `wg1` is the outbound upstream tunnel. Confirmed:

```
interface: wg0            listening port: 51820   Address = 10.255.255.1/24
  peer fK8fGU/1sTZ…  allowed ips 10.255.255.10/32  handshake 1m ago,  4.95 GiB in / 2.58 GiB out
  peer BcSG+ZFDPqQ…  allowed ips 10.255.255.11/32  (no handshake — configured, idle)

interface: wg1            listening port: 57700
  peer urb2h7hCRkZ…  endpoint 188.166.157.2:51821  handshake 1m ago,  1.45 MiB in / 2.28 MiB out
```

`wg0.conf` also carries, on every peer, `PersistentKeepalive = 25`, and on the
interface:

```
PostUp   = sysctl -w net.ipv4.ip_forward=1
PostUp   = iptables -A FORWARD -i wg0 -j ACCEPT
PostUp   = iptables -A FORWARD -o wg0 -j ACCEPT
PostDown = iptables -D FORWARD -i wg0 -j ACCEPT
PostDown = iptables -D FORWARD -o wg0 -j ACCEPT
```

> **Correction to the design's Context.** It states `wg1` "is no longer used and
> will be removed as separate cleanup." `wg1` has a **live handshake and active
> traffic** to 188.166.157.2. It is in use. Non-Goal "removing wg1" still holds —
> but not for the stated reason, and it must not be removed on the assumption
> that it is idle.

The module's config for adoption is therefore:

```
host_ip        192.168.0.254
interface      wg0
listen_port    51820
client_subnet  10.255.255.0/24
server_address 10.255.255.1/24        (equals the derived default)
post_up        ["iptables -A FORWARD -i wg0 -j ACCEPT",
                "iptables -A FORWARD -o wg0 -j ACCEPT"]
               # the ip_forward PostUp is rendered unconditionally — do NOT
               # list it here or it will appear twice
post_down      ["iptables -D FORWARD -i wg0 -j ACCEPT",
                "iptables -D FORWARD -o wg0 -j ACCEPT"]
peers          [{name: "primary-laptop", public_key: "fK8fGU/1sTZUGzWtgA+BedbdmmuplE8EoLLCn6ksyiI=",
                 allowed_ips: "10.255.255.10/32", persistent_keepalive: 25},
                {name: "moira-laptop",   public_key: "BcSG+ZFDPqQ6f9ewz0lL0gpfjVnoAFgQ/hPZpmJEygg=",
                 allowed_ips: "10.255.255.11/32", persistent_keepalive: 25}]
```

The server private key is **not** listed and never will be: it is adopted from
`wg0.conf` on the host into `/etc/wireguard/wg0.key` and never transits celilo.

### §1.4 — `network.vpn.subnet` is unset

```
$ celilo system config get network.vpn.subnet
Error: System config key not found: network.vpn.subnet
```

Confirmed: the key technitium derives `vpn_subnet` from could not be set. This
change adds it to the shipped schema; `on_install` records `10.255.255.0/24`.

### §1.1 / §1.2 — what celilo fails to emit

`--dry-run` with the loop running prints nothing, which only proves the loop is
working. The evidence that matters is the diff of the **live table**
(`iptables-save`) against **celilo's rendered file** (`/etc/iptables/rules.v4`) —
read-only, and it does not require stopping the keeper. Live-but-not-rendered:

| # | rules | who fixes it |
|---|---|---|
| **A** | `FORWARD -i wg0 -d {10.0.10,10.0.20,10.0.30,10.0.120}.0/24 ACCEPT` | **this change** (as `-s 10.255.255.0/24 -d …`) |
| **B** | `FORWARD -s {dmz,app,secure} -d 10.0.120.0/24 ACCEPT` | **nothing yet** — see D4a |
| **C** | `POSTROUTING -s {dmz,app,secure,mgmt} -o vlan192 MASQUERADE` | `firewall-converge-safety` §2 |
| **D** | `FORWARD -s {dmz,app,secure,mgmt} -o vlan192 ACCEPT` | subsumed by celilo's `-o vlan192 ACCEPT` (already rendered) |

> **Note on A:** the keeper grants wg0 reach to **four** networks, including the
> control plane `10.0.120.0/24`. `secure-mgmt` is deliberately not a zone tier,
> so rendering trusted sources against the tier matrix alone would have silently
> dropped the VPN's reach to celilo-mgr — the single thing an admin VPN most
> needs. Found by this baseline; fixed by `controlPlaneSubnet` in
> `ruleset-renderer.ts`, with a test pinning that the control plane is never
> rendered as reaching itself.

---

## The conclusion that changes §8

**`fw-keeper.sh` cannot be retired by this change alone.** Deploying the
wireguard module closes gap **A** and nothing else. If the keeper stops with
**C** unfixed, every segmented zone loses internet egress: celilo renders no
`POSTROUTING` rule at all on this firewall, because `externalIface` is null and
the renderer only emits MASQUERADE on an external edge. The keeper is currently
load-bearing for zone internet access, not just for the VPN.

So §8.3's acceptance criterion — "`--dry-run` reports nothing missing" — **will
not hold** after this change. Expect it to report **B** and **C**. That is the
correct, informative outcome, not a failure of the deploy.

**Do not perform §8.5 (remove `/tmp/fw-keeper.sh`) as part of this change.**

### What must ship before the keeper can go

1. **C — `firewall-converge-safety` §2.** Emit
   `POSTROUTING -s <zone> -o <egressIface> MASQUERADE` when `externalIface` is
   null and `egressIface` is set. This is the proposal's carry-forward item (1);
   the baseline is the evidence for it.
2. **B — zone → control plane.** Per D4a the renderer deliberately does not grant
   this, and widening it would give every zone a standing inbound path to the
   management plane. The celilo-native fix is narrower: the services on
   celilo-mgr that zones legitimately reach (apt repo, module registry, event-bus
   ingress) should call `exposeService`, which renders a per-service
   `-d <celilo-mgr> -p tcp --dport N ACCEPT`. Until then the keeper supplies B.

---

## §8 Cutover runbook

Read the whole thing before starting. Every step names its abort condition.

### Before you begin

- [ ] Have a **console or LAN path** to `briq` that does not go over `wg0`. The
      deploy reconfigures the tunnel you are probably connected through.
- [ ] Leave `fw-keeper.sh --loop` **running**. It only ever adds rules and never
      writes `rules.v4`, so it cannot fight the converge.
- [ ] Take a copy of the current state to diff against:
      `ssh root@192.168.0.254 'iptables-save' > before.txt`
- [ ] Confirm `celilo module list` shows `iptables` deployed and healthy.

### 8.1 — Deploy the module, adopting in place

Stage the config from §1.3 above, then deploy. Use `/celilo-deploy`, or:

```
celilo module import wireguard
celilo module config set wireguard interface wg0
celilo module config set wireguard host_ip 192.168.0.254
celilo module config set wireguard listen_port 51820
celilo module config set wireguard client_subnet 10.255.255.0/24
# peers / post_up / post_down are arrays — set them via the config interview
# or `celilo module config set` with a JSON value.
celilo module deploy wireguard
```

**Expected log lines**, in order:

```
wireguard: adopted the existing key for wg0 (not regenerated)
wireguard: wg0 synced in place (sessions preserved)
wireguard: network.vpn.subnet = 10.255.255.0/24
wireguard: <ip>:51820/UDP exposed
wireguard: 10.255.255.0/24 registered as a trusted source — reach now survives a converge
```

**ABORT** if you see `CELILO_KEY_GENERATED` instead of `adopted`, or
`wg0 brought up` instead of `synced in place`. Either means it did not adopt the
running tunnel. Restore `/etc/wireguard/wg0.conf.backup` and stop.

**ABORT** if the deploy fails naming `greenwave` — that would mean the firewall
capability resolved to the wrong provider.

### 8.2 — Confirm the reach is rendered

```
ssh root@192.168.0.254 'grep -- "-s 10.255.255.0/24 -d " /etc/iptables/rules.v4'
```

Must show **four** lines: dmz, app, secure, and `10.0.120.0/24`.

`rules.v4` is celilo's rendered output — the keeper never writes it — so finding
them there is proof the *converge* emits them, not the script.

**ABORT** if fewer than four appear. In particular, a missing `10.0.120.0/24`
line means `controlPlaneSubnet` did not reach the renderer.

### 8.2b — Prove it survives an unrelated converge

The actual promise of this change. Trigger a converge from another module:

```
celilo module run-hook caddy on_install     # or any module that exposes a service
ssh root@192.168.0.254 'grep -c -- "-s 10.255.255.0/24 -d " /etc/iptables/rules.v4'
```

Must still be `4`.

### 8.3 — Run the keeper's dry-run

```
ssh root@192.168.0.254 'pkill -f "fw-keeper.sh --loop"'
ssh root@192.168.0.254 'bash /tmp/fw-keeper.sh --dry-run'
```

**Expected — and this is a pass, not a failure:** it reports the **B** and **C**
rules missing, and reports **nothing** for the four `-i wg0 -d …` rules. The VPN
rules are gone from its output because celilo now emits equivalent reach by
subnet; everything else it lists is out of scope for this change.

**ABORT and restart the keeper** if any `-i wg0` line still appears — the module
did not take ownership.

### 8.4 — Verify by real signal

With the keeper still stopped, from a VPN client (10.255.255.10):

```
ssh <a box in dmz>          # e.g. caddy at 10.0.10.10
ssh 10.0.120.10             # celilo-mgr — the control-plane reach from §1 gap A
```

Both must connect. This is the only step that proves reach; a rule string does
not.

**Then restart the keeper immediately**, because C is still unfixed:

```
ssh root@192.168.0.254 'nohup bash /tmp/fw-keeper.sh --loop >/tmp/fw-keeper.log 2>&1 &'
ssh root@192.168.0.254 'pgrep -af fw-keeper'
```

Verify a zone box can still reach the internet before you walk away.

### 8.5 — DO NOT remove the script

Blocked on **B** and **C** above. Instead, correct the script's header, which
currently promises an exit condition that will not arrive:

```
- # Remove when firewall-converge-safety ships: the renderer will emit these.
+ # The VPN rules (-i wg0) are GONE from here: the `wireguard` module owns them
+ # and the converge renders `-s 10.255.255.0/24 -d <zone>`. What remains is
+ # (B) zone -> control plane and (C) downstream MASQUERADE. Remove this script
+ # only when both are rendered — see
+ # openspec/changes/wireguard-module/BASELINE_AND_CUTOVER.md.
```

And delete the `ALLOW_VPN_ADMIN` block, so the script stops re-adding rules
celilo now owns — a duplicate rule is harmless but hides whether the converge is
actually doing its job.

### Rollback

The tunnel is the risk, and it is recoverable at every step:

- `/etc/wireguard/wg0.conf.backup` is the pre-change config, and
  `applyRenderedConfig` also leaves `wg0.celilo-body.celilo-bak`.
- Restore and re-sync without dropping the interface:
  `wg-quick strip /etc/wireguard/wg0.conf.backup > /tmp/s && wg syncconf wg0 /tmp/s`
- The server key is never regenerated, so peers stay valid across a rollback.
- To undo the firewall side: `celilo module remove wireguard` runs `on_uninstall`,
  which withdraws the trusted source and unexposes the port, and deliberately
  leaves `wg0` running.
