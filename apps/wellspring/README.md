# wellspring (`ws`)

A macOS network diagnostic that tells you **which question to ask next**.

The problem this exists for is not "I cannot find the answer." It is "I do not
know what to look at." So `ws` does not print a dashboard — it prints a
**ladder**, and a failing rung explains everything above it.

```
link → address → gateway → overlay → resolver → resolution
                                   → transit → captive → app → fleet
```

Full design and rationale: `openspec/changes/wellspring-network-doctor/`
(`proposal.md`, `design.md`, `specs/wellspring/spec.md`, `tasks.md`).

---

## Status — what is built

**Built (§1–§3):** the depth primitive, and the **overlay**, **resolver** and
**resolution** rungs.

**Not built yet:** the link / address / gateway / transit / captive / app /
posture rungs (§4), the finding suppression pass (§5), the real report and the
`ws watch` TUI (§6), the fleet rung (§7), the privileged helper (§8), and
actions/undo (§9).

`ws` says so in its own output. A rung that has not been built is reported as
**not evaluated** — never as green. That distinction is the whole point of the
tool and it applies to the tool's own coverage too.

```bash
bun run dev          # run from source
bun run build        # -> dist/ws, a self-contained binary
ws                   # rendered report
ws --json            # complete structured findings
```

Exit code is 1 when any finding is a fault, 0 otherwise.

---

## The one thing to understand: `ping` is the least trustworthy signal

`ping` is untrustworthy in **both** directions. It succeeds for hosts whose
service is dead, and it fails for hosts that are perfectly healthy but drop
ICMP. So `ws` never asks "is it up?" — it probes at three depths and reads the
**disagreement between them** as the diagnosis.

| L3 ICMP | L4 connect | L7 protocol | verdict |
|---|---|---|---|
| ✅ | ✅ | ✅ | healthy |
| ✅ | ✅ | ❌ | **service misconfigured** — reachable, not working |
| ✅ | ❌ | — | port filtered (local `pf` / app firewall / remote policy) |
| ❌ | ✅ | ✅ | **ICMP filtered. Healthy. Not a fault.** |
| ❌ | ❌ | — | routing failure or host down |
| ✅ | ✅ | ⚠ wrong | intercepted — everything "succeeds", nothing works |

Row 2 is why this tool exists. On the machine it was designed against, an
overlay-supplied DNS resolver replied to ICMP, accepted TCP on port 53, and
returned an **empty answer** for the very domain it was scoped to. Two green
rungs above a dead service.

Row 4 is why ICMP must never gate anything. Plenty of networks drop ICMP
entirely and work perfectly; a tool that leads with `ping` calls them broken.

**No rung may conclude reachability from the L3 result alone.** This is enforced
by `src/gates.test.ts`, not by convention: a rung may *run* an ICMP probe, but
its result may only travel into the depth primitive, never into a branch.

---

## What the built rungs check

### overlay

Overlay truth has three sources and they disagree, so all three are reported and
the disagreement is named rather than resolved:

| source | what it tells you | availability |
|---|---|---|
| route table (`netstat -rn`) | what the tunnel **claims** to carry | always |
| egress identity | where traffic **actually** exits | ambiguous when the tunnel terminates on the carrier you already use |
| handshake + counters (`wg show`) | whether bytes actually **move** | only for `wg-quick`-managed tunnels |

- A tunnel holding the default route is reported as *claiming* all traffic —
  never as carrying it.
- The egress probe runs over the default path **and** bound to the physical
  default route's interface. When both answers agree, that is reported as
  **indeterminate**, not as corroboration.
- A handshake older than 5 minutes is a fault even though the interface is up,
  the routes are installed, and `scutil` reports Connected.
- When handshake and counters are unavailable, that is reported as a **blind
  spot**, with migration to `wg-quick` as the remediation — and the routes are
  still reported.

### resolver

- The effective resolver set and its **precedence**. `order` in `scutil --dns`,
  not the host's own configuration, decides who answers.
- **Configured versus DHCP-offered** resolvers. This is the highest-value check
  in the tool and it is entirely stateless — it needs no history, which is why
  it can catch an override whose origin has been forgotten.
- An **overlay-supplied resolver that outranks the configured one**, naming what
  it displaces and for which domains. `networksetup -getdnsservers` reports the
  resolver being displaced, so this is not discoverable from host configuration.

### resolution

Every resolver in the effective set is asked a question **it is expected to be
able to answer**, and `NXDOMAIN` / `SERVFAIL` / `REFUSED` / empty `NOERROR` are
kept distinct because they imply different faults.

A domain-scoped resolver is asked for its own zone as `SOA` — an `A` query
against a zone apex can legitimately return an empty `NOERROR`, which would be a
false alarm from the one check that exists to catch a real empty answer. The
scope is taken from **both** sections of `scutil --dns`: an overlay resolver
routinely appears unscoped in the default set (where it outranks everything) and
scoped to its real domain in the interface-scoped section.

---

## ⛔ Prerequisite blocked on the operator: migrate WireGuard to `wg-quick`

**Task §0 of `tasks.md` has NOT been done, and was not done by the agent that
built §1–§3.** It requires exporting private keys from a GUI application and
running privileged commands on the operator's personal laptop. It is the
operator's to run.

Until it is done, the overlay rung's blind-spot finding fires for every
connected tunnel — correctly. `wg show` returns **empty output with exit 0** for
tunnels created by the WireGuard macOS app: they are `com.wireguard.macos`
Network Extension configurations with no `/etc/wireguard` presence, so the CLI
cannot see them at all.

### What is lost without the migration

| signal | GUI app | `wg-quick` |
|---|---|---|
| up/down, profile name | ✅ `scutil --nc list` | ✅ |
| routes claimed | ✅ `netstat -rn` | ✅ |
| **latest handshake** | ❌ | ✅ |
| **rx/tx counters** | ❌ | ✅ |
| peer endpoint, AllowedIPs | ❌ | ✅ |
| toggle without sudo | ✅ | ❌ |
| on-demand rules, survives reboot | ✅ | ❌ |

Latest-handshake age is the single highest-value tunnel health signal and the
one the GUI withholds. A stale-handshake tunnel presents as fully healthy —
interface up, routes installed, `scutil` reporting Connected — while passing no
traffic.

### The procedure

> These files contain **private keys**. Every step below assumes owner-only
> permissions, and nothing here should be copied through a shared location, a
> clipboard manager, or a terminal that is being recorded.

1. **Export each tunnel from the WireGuard app.** In the app: select the tunnel
   → *File → Export Tunnels to Zip…* (or *Edit* the tunnel and copy the config
   text). Save to a directory only you can read.

   ```bash
   mkdir -p ~/wg-export && chmod 700 ~/wg-export
   ```

2. **Place the `.conf` files** where `wg-quick` looks for them, owner-only. On
   Homebrew's WireGuard that is `/opt/homebrew/etc/wireguard`:

   ```bash
   sudo mkdir -p /opt/homebrew/etc/wireguard
   sudo chmod 700 /opt/homebrew/etc/wireguard
   sudo install -m 600 -o root ~/wg-export/<name>.conf /opt/homebrew/etc/wireguard/<name>.conf
   ```

   The **file name is the interface name**, so keep it short and kebab-case.

3. **Bring one tunnel up and confirm the signals appear.** Do this with the
   app-managed profile still installed, so there is a way back:

   ```bash
   sudo wg-quick up <name>
   wg show                       # MUST now list the interface, its peers,
                                 # `latest handshake` and `transfer`
   ws                            # the blind-spot finding should be gone
   ```

   If `wg show` is still empty, stop — the migration has not worked and removing
   the app profile would leave you with neither.

4. **Only then remove the app-managed profile** for that tunnel, one tunnel at a
   time. Repeat 2–4 for each.

5. **Capture a real `wg show` fixture** for task §0.4 and drop it into
   `test-fixtures/wg-show.txt`, replacing the documented-format placeholder that
   is there now. Sanitize it the way `test-fixtures/README.md` describes:
   **public keys and endpoints must not be committed verbatim.**

### What changes for you afterwards

- **Toggling a tunnel now requires privilege.** `scutil --nc start|stop` drives
  app-managed tunnels without sudo; `wg-quick` does not. Until §8 (the
  privileged helper) lands, toggling is a manual invocation:

  ```bash
  sudo wg-quick up <name>
  sudo wg-quick down <name>
  ```

- **On-demand rules and reboot persistence are lost.** The app reconnects on its
  own; `wg-quick` does not.

Both are accepted deliberately — see `design.md` § The GUI-WireGuard blind spot.

Two further consequences found by actually doing the migration, neither of which
is in `design.md`:

- **`wg show` requires root.** The control socket
  (`/var/run/wireguard/<iface>.sock`) is `root:daemon 0600`, so an unprivileged
  run is refused **even for tunnels `wg-quick` manages itself**. Migrating makes
  handshake age and byte counters *exist*; it does not make them readable by
  `ws`. Until §8 ships a `wg-show` **read** verb — which the design's verb list
  does not currently include — `ws` reports the tunnel as a blind spot and names
  permission as the cause. `sudo wg show` reads it by hand.

- **You cannot change DNS by hand while the tunnel is up.** `wg-quick`
  backgrounds a route monitor that re-applies the config's `DNS =` on every
  routing event and re-arms every 2 seconds, so a manual
  `networksetup -setdnsservers` is reverted within seconds and appears to have
  done nothing. Bring the tunnel down first.

---

## The macOS commands `ws` wraps

All present in the base macOS install; **no Homebrew dependency** except `wg`
itself, whose absence is a reported blind spot rather than an error.

| command | what it gives | notes |
|---|---|---|
| `scutil --dns` | the effective resolver stack, with `order` and `if_index` | parsing precedence correctly is the whole game |
| `scutil --nc list` | VPN profiles, connection state, managing extension | sees GUI tunnels that `wg show` cannot |
| `netstat -rn -f inet` | the route table | what a tunnel *claims* |
| `route -n get default` | the default gateway | |
| `arp -n <gateway>` | the gateway's MAC | §4.3 |
| `ipconfig getsummary <iface>` | SSID, BSSID, **DHCP-offered DNS** | no sudo needed |
| `networksetup -listnetworkserviceorder` | service name → BSD device | how a configured resolver is matched to a lease |
| `networksetup -getdnsservers <service>` | the configured override | the diff against the DHCP offer is the tool's best check |
| `dig` | rcode, latency, `+tcp`/`+notcp`, truncation | the L7 DNS probe |
| `nc -z` | transport connect, refused-vs-silent | the L4 probe; it bounds its own connect |
| `curl` | HTTP status, body, TLS chain verification, `--interface` | the L7 HTTP probe and the egress-identity probe |
| `ping` | ICMP echo | recorded as **one input** to a verdict, never as a verdict |
| `wg show` | handshake age, byte counters, peers | **empty for GUI-managed tunnels** |
| `socketfilterfw`, `pfctl` | firewall posture | §4.7, not built |

**Not present on this platform — do not depend on them:** `socat`, `nmap`,
`mtr`. `airport` was removed in Sonoma; `wdutil info` needs sudo. Use
`ipconfig getsummary`.

---

## Constraints this package holds to

- **No runtime dependency on `@celilo/*`.** A diagnostic must not depend on the
  thing it diagnoses, and a broken network is exactly when `bun install` cannot
  run. Enforced by `src/gates.test.ts`, because the requirement dies quietly
  otherwise.
- **Offline is the design center.** Every rung runs, and a report is produced,
  with no network and no reachable celilo.
- **Every probe is bounded**, and the whole run shares a budget. A probe that
  does not answer is a result, never a hang.
- **No literal address is canonical.** Roles — gateway, configured resolver,
  overlay-supplied resolver — are the durable names. Test fixtures use RFC 5737
  documentation ranges so that no literal in the repo can be mistaken for real
  infrastructure. See `test-fixtures/README.md`.
- **The finding shape and TUI patterns are copied from celilo, never imported.**

## Tests

```bash
bun test src/          # unit + fixture-driven parser tests
bunx tsc --noEmit
bunx biome check .
```

The parsers are the largest correctness surface in the tool — a parser that
silently returns `[]` produces a diagnostic that confidently reports a healthy
network it never looked at. They are tested against output captured from a real
machine, and every test asserts on content, never merely that parsing did not
throw.
