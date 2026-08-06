# WireGuard rollout — inputs from the wellspring work

Companion to [`openspec/changes/wireguard-module/`](../wireguard-module/), which
owns the rollout itself (module, firewall registration, `network.vpn.subnet`,
the `fw-keeper.sh` cutover). **This document does not restate that plan.** It
records what building and running `wellspring` against the live machine proved
about the VPN, and what the rollout has to change as a result.

Kept current as wellspring develops. Every claim below is an observation with a
date, not a design assertion.

> **Addresses here are observations from one operator's machine, recorded as
> evidence.** They are not canonical and MUST NOT be copied into specs, tests or
> module code. The durable names are roles: *tunnel endpoint*, *internal
> resolver*, *DHCP-offered resolver*, *public address*.

## Also not covered here

The other rollout worktree surfaced two blockers. **One of them is no longer
true, and this section said otherwise for long enough to be worth a note about
why.**

- ~~`@celilo/capabilities` version pins: `^0.7.1` cannot resolve `0.8.0`, so
  nineteen modules would bundle capabilities without `registerTrustedSource`.~~
  **RESOLVED — verified 2026-08-05.** capabilities is `0.9.1` and every module
  pins `^0.9.1`, `modules/wireguard/scripts` included. Re-check rather than
  trusting this line:

  ```sh
  python3 -c "import json;print(json.load(open('packages/capabilities/package.json'))['version'])"
  grep -h '"@celilo/capabilities"' modules/*/scripts/package.json | sort -u
  ```

  If the range no longer covers the published version, it is live again.

- **Release scoping — still live, verified 2026-08-05.** A publish from `main`
  ships every merged-but-unpublished change to the fleet, not just the one you
  meant. `.forgejo/workflows/release.yml`'s publish step runs npm and the module
  registry over the whole workspace with no per-change scoping. Belongs to that
  plan.

A resolved blocker left standing is not harmless. This one was quoted into an
agent's brief as a live constraint the day after it stopped being one; the agent
re-checked and moved on, but the next reader might have planned around it. **Any
claim here that gates work should carry the command that re-establishes it** —
that is what the two blocks above now do, and what the evidence log below has
always done.

---

## Evidence log — 2026-08-04

Established by running the tool, not by reading configuration.

| # | Observation | How it was established |
|---|---|---|
| E1 | `wg show` returns **empty, exit 0** for GUI-app-managed tunnels | run directly |
| E2 | `wg show` requires **root** even for `wg-quick`'s own tunnels — the socket is `root:daemon 0600` | run unprivileged after migrating |
| E3 | `wg-quick` on macOS applies `DNS =` by rewriting **every** network service via `networksetup`, and restores on `down` | read `set_dns`/`del_dns`; confirmed in the live `up` output |
| E4 | `wg-quick` backgrounds a route monitor that re-applies DNS on every routing event **and every 2s** | read `monitor_daemon`; confirmed by a hand-set resolver being reverted |
| E5 | The tunnel endpoint is resolved once, at `wg setconf`, **before** `wg-quick` switches DNS | ordering in the live `up` output |
| E6 | The pre-tunnel resolver at home is the DHCP-offered one — the router and the carrier, **not** the internal resolver | `ipconfig getsummary en0` |
| E7 | The remote profile's hardcoded endpoint was **stale**: it dialled `71.36.112.98` while the site's public address was `71.36.98.32` | `sudo wg show` vs an egress probe |
| E8 | That tunnel **never handshook**: no `latest handshake` line, `0 B received, 592 B sent` | `sudo wg show` on the hotspot |
| E9 | The hotspot blocked the tunnel profile's public resolver on port 53 at both L4 and L7, so the client had no working DNS at all | `ws` resolution rung |
| E10 | Two `wg-quick` tunnels with overlapping `AllowedIPs` conflict: the second gets `route: File exists` and installs almost none of its routes | live `up` output |
| E11 | Tunnel config filenames are capped at **15 characters** (`^[a-zA-Z0-9_=+.-]{1,15}$`) | `wg-quick` rejected a 19-char name |

## Evidence log — 2026-08-05

| # | Observation | How it was established |
|---|---|---|
| E12 | A tunnel's **logical name** needs root too. `wg-quick` records it in `/var/run/wireguard/<logical>.name`, mode `0400 root:daemon`, so an unprivileged run cannot map the real interface (`utunN`) back to the name the operator uses | `ls -la /var/run/wireguard` after migrating; `cat` returned `Permission denied` |
| E13 | Both **filenames** in that directory are listable without privilege — `<logical>.name` and `<real>.sock` — so the mapping is recoverable from the listing alone wherever exactly one of each is unpaired | implemented and tested against a real directory with a `chmod 000` name file |

E7 and E8 together are the rollout's central justification: a literal endpoint
address silently rots, and the tunnel presents as configured while carrying
nothing.

---

## What has to change, by component

### technitium — hand out the internal resolver over DHCP

**Why the rollout needs it.** By E5 and E6, the endpoint name is resolved by
whatever resolver the network handed out *before* the tunnel exists. Today that
is the router plus the carrier, so the internal split-horizon view is never
consulted at the one moment it decides which address the client dials. A
split-horizon answer for the tunnel endpoint is therefore inert until DHCP
offers the internal resolver.

- [ ] technitium re-deploys the DHCP configuration on the ISP router so the
      internal resolver is the offered resolver for the LAN
- [ ] Confirm with `ipconfig getsummary <iface>` that the offer changed —
      the DHCP *offer*, not the configured value, is the thing to check
- [ ] Publish the tunnel endpoint name in the internal view, pointing at the
      **LAN-side** address of the tunnel host

This also retires a standing false signal: with the offer corrected, the
host-side resolver setting stops diverging from it, and `ws`'s divergence
finding goes quiet for the right reason instead of being explained away.

### wireguard module — own the endpoint name, server side

- [ ] Publish the tunnel endpoint as a **name** via the existing `dns_registrar`
      capability (namecheap DDNS). Do not build a DDNS mechanism; celilo has one
- [ ] Poll for ISP address changes and re-register. E7 is what happens without
      this
- [ ] Register the listen port through `firewall.exposeService` (already in the
      wireguard-module plan; noted here only because E8's failure mode is
      indistinguishable from a closed port without E2 being readable)
- [ ] Decide and record the polling interval, and what it costs to be wrong by
      one interval

### client configuration — eventually, but decide the shape now

- [ ] `Endpoint` becomes a **name**, not an address
- [ ] A **client-side re-resolve** loop. This is a separate requirement from the
      DDNS updater and is easy to conflate: updating the DNS record does not
      reach into an already-established tunnel, which holds the address it
      resolved at `up` forever. Needs a periodic
      `wg set <iface> peer <key> endpoint <name>:<port>`. Homebrew's
      `wireguard-tools` ships no re-resolver
- [ ] Collapse the home/away profiles into **one config**: keep `AllowedIPs`
      identical (it is crypto-routing, and genuinely does not vary by location),
      set `Table = off`, and install routes from a `PostUp` script that skips any
      subnet the host is currently attached to. `wg-quick` supports both
      directives
- [ ] Until then: **never run both profiles at once** (E10)
- [ ] Config filenames ≤ 15 characters (E11)
- [ ] Document that `wg-quick` rewrites every service's resolver and restores it
      on `down` (E3), that a hand-set resolver cannot survive while a tunnel is
      up (E4), and that a teardown that never runs leaves the machine pointing at
      a resolver that no longer exists

### wellspring — what the rollout needs the tool to be able to see

- [x] **§8's helper needs a `wg-show` READ verb.** The design's verb set was
      `dns-set`, `vpn-up`, `vpn-down`, `pf-show` — all mutations plus one read.
      By E2, handshake age and byte counters are unreadable unprivileged, so the
      single highest-value tunnel health signal is invisible to an ordinary run.
      Migrating to `wg-quick` makes that signal *exist*; it does not make it
      *readable*. **Shipped**: `wg-show` is in the helper's verb set, and the
      full ladder reads a live handshake through it (`"<tunnel>" handshook 82s
      ago`, with byte counters and allowed IPs). The quick tier deliberately
      does not invoke `sudo`, and says so rather than reporting silence
- [x] **E12/E13 corollary: the helper alone was not enough.** With the name
      mapping empty, the handshake read through the helper was keyed to `utunN`
      while the tunnel the operator knows by name was reported as never
      inspected — *in the same report as its own fresh handshake*, on a machine
      routing DNS, ssh and the fleet rung through it. Recovering the mapping
      from the directory listing (E13) is what made the signal legible. It also
      makes two overlay finding keys stable across reboots, which `utunN`
      numbering had prevented
- [ ] Keep the stale-handshake check: it is the detector for E7. A tunnel whose
      endpoint has rotted shows exactly E8's signature — interface up, routes
      installed, connection state fine, no handshake
- [ ] Resolver-divergence findings must stay symmetric (see below)

---

## Corrections this work forced on its own assumptions

Recorded because each was believed, acted on, and wrong — and because the
rollout is likely to meet the same three.

1. **"The tunnels are GUI-managed, so handshake data is missing."** True before
   the migration, false after, and the tool went on saying it — telling the
   operator to redo a migration they had completed. The real cause was E2.
   *Lesson: name the cause you observed, not the cause you expect.*

2. **"A resolver configured differently from the DHCP offer is a forgotten
   override."** The host-side resolver was the deliberate internal one and the
   DHCP server was the side that was wrong. The remediation offered would have
   destroyed internal name resolution **and silenced the finding**, since the
   two would then agree. A divergence is symmetric evidence; which side is wrong
   is a question about intent, and intent is not readable from the machine.

3. **"A search domain tells you what a resolver serves."** It does not — it is a
   name-completion suffix. Because `wg-quick` sets one system-wide (E3), every
   resolver on the machine appeared scoped to the private zone, and the tool
   asked a public resolver for that zone's `SOA`. On that hotspot port 53 was
   blocked (E9) so the misdirection was masked; with the port open it would have
   faulted a healthy public resolver.

---

## Open questions

- **Does the ISP router hairpin?** Undetermined. An earlier probe of the public
  address on the tunnel port was invalid — it tested TCP against a UDP service
  and proved nothing. The real test is bringing the remote profile up *at home*,
  with a corrected endpoint, and checking for a handshake. This decides whether
  one endpoint name can serve both locations or whether the split-horizon view
  is load-bearing.
- **Was E8 caused by the stale address alone**, or does that carrier also block
  outbound UDP on the tunnel port? Retest with a corrected endpoint before
  concluding.
- **What polling interval** for ISP address changes, and what is the worst-case
  outage that follows from it.
