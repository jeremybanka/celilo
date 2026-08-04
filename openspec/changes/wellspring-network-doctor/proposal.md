## Why

Diagnosing a broken laptop network is a skill exercise performed under stress, in
a coffee shop, with no reference material. The operator knows the pieces — Wi-Fi,
DHCP, gateway, VPN, resolver, firewall — but not the *order* to interrogate them,
and macOS hides most of the answers behind tools (`scutil`, `networksetup`,
`ipconfig getsummary`) whose invocations are hard to remember precisely when you
need them.

The failure this causes is not "I can't find the answer." It is "I don't know
which question to ask next."

A read-only survey of the authoring machine on 2026-08-04 found two real defects
the operator was unaware of, both in classes that a naive tool would miss:

1. **A forgotten manual DNS override.** DHCP offered two nameservers; the Wi-Fi
   service was pinned to a third, set at some unrecorded past time. Nothing
   surfaces this — `scutil --dns` shows the effective resolver, and it looks
   entirely normal. The defect is only visible as a *diff* between what DHCP
   offered and what is configured, and no macOS tool presents that diff.

2. **A resolver that is reachable and does not work.** The VPN injects a
   supplemental resolver, scoped to a domain, at a priority that outranks the
   host's own configured resolver. That resolver answers ICMP, accepts TCP on
   port 53, and returns an empty answer for the domain it is scoped to. Every
   reachability check short of speaking DNS reports it healthy.

The second finding generalizes into the central technical claim of this change:
**`ping` is the least trustworthy signal in network diagnosis, in both
directions.** It returns success for hosts whose service is dead, and failure for
hosts that are entirely healthy but drop ICMP. A tool that leads with it produces
both false alarms and false reassurance.

The operator is about to roll out `wireguard-module`, which changes VPN
addressing, split-horizon DNS, and firewall trust in one motion — precisely the
layers that are hardest to diagnose and where a wrong guess costs the most. This
tool is wanted *before* that rollout, as the instrument for it.

## What Changes

- **A new standalone CLI, `wellspring` (binary `ws`), lives in-repo at
  `apps/wellspring`** and compiles to a single self-contained binary. It has no
  runtime dependency on `@celilo/*`, no database, and no network requirement. A
  diagnostic tool that cannot start when the network is broken is not a
  diagnostic tool.

- **Findings are organized as a ladder, not a list.** Each rung
  (`link → address → gateway → overlay → resolver → resolution → transit →
  captive → app → fleet`) is an ancestor of those above it, and a failing rung
  suppresses its descendants. This adopts the suppression semantics already
  specified for celilo's alerting — *"Suppressed alerts SHALL still be recorded
  and listed, so the full blast radius is visible, but SHALL NOT notify"* —
  applied to a network topology instead of a deployment topology. The operator
  sees one thing to fix and the full extent of what it explains.

- **Reachability is probed at three depths — L3 (ICMP), L4 (TCP/UDP connect),
  L7 (protocol exchange) — and the disagreement between depths is the
  diagnosis.** ICMP-fails-but-TCP-succeeds is a healthy host on an
  ICMP-filtering network and SHALL NOT be reported as a fault. TCP-succeeds-but-
  protocol-fails is a misconfigured service and is reported as one. This
  primitive is the tool's core mechanism, and no rung is permitted to conclude
  reachability from ICMP alone.

- **Configured DNS is compared against DHCP-offered DNS**, and a divergence is a
  first-class finding. This check is stateless — it needs no history — and it is
  the one that catches the defect above.

- **Overlay (VPN) state is reported from three independent sources** — the route
  table (what the tunnel *claims*), an egress-identity probe (where traffic
  *actually* exits), and tunnel handshake/transfer counters (whether bytes
  actually *move*) — and their disagreement is named rather than resolved
  silently. A tunnel whose interface is up, whose routes are installed, and whose
  last handshake is stale is the most common "VPN is up but nothing works"
  failure, and it is invisible to every other signal.

- **Underlay and overlay paths are probed independently.** With a full-tunnel
  VPN, "can I reach the internet" conflates a carrier fault with a tunnel fault.
  Binding a probe to the physical interface separates them.

- **GUI-managed WireGuard tunnels are reported as a diagnostic blind spot.** On
  macOS, tunnels owned by the WireGuard app are Network Extension configurations;
  `wg show` returns nothing for them, so handshake age and byte counters — the
  only unambiguous tunnel-health signals — are unavailable. **Migrating the
  operator's tunnels to `wg-quick` management is therefore a prerequisite of this
  change**, so the overlay rung can rely on those signals. The blind-spot finding
  is retained regardless, so that a tunnel drifting back to app management is
  reported as unobservable rather than as healthy.

- **Fleet health is read from celilo's alerts, not re-derived.** celilo already
  runs monitors with their own suppression; the fleet rung consumes
  `alerts list --json` over the existing remote API and caches it. This is
  strictly one-directional: **wellspring never writes to celilo, never emits
  alerts into it, and is never a celilo monitor.** Its alerts fire exactly when
  celilo is unreachable, so any dependency on that path would be inert when it
  mattered. wellspring keeps its own local alert store.

- **Privileged remediations run through a root-owned helper with a closed verb
  set**, installed once via `/etc/sudoers.d`. The helper is a separate file from
  the `ws` binary — naming a user-writable binary in a NOPASSWD rule would make
  writing that file equivalent to passwordless root. `pf` is exposed read-only;
  rule mutation is printed for the operator to run, never fired.

- **Every action records its inverse.** The fear of a remediation button on a
  network you are already lost on is not the change — it is the absence of a way
  back.

## Non-Goals

- **Reporting to celilo.** Explicitly excluded, per above. The data flows one way.
- **Managing the fleet.** wellspring diagnoses the machine it runs on. Anything
  that acts on fleet infrastructure belongs in `celilo`.
- **Cross-platform support.** macOS only. Every probe is a macOS-specific
  invocation, and generalizing them before there is a second platform to serve
  would be speculative.
- **The journal and the ambient daemon.** Recording network posture over time,
  keyed by location fingerprint, and notifying on change — deferred. The
  highest-value checks (the DHCP-offer diff above) are stateless, and a journal
  is only genuinely useful once a daemon is populating it. Both are tracked as
  follow-on work, not scoped here.
