# wellspring — design

## Context

`wellspring` (binary `ws`) is a macOS network diagnostic tool for the operator's
own laptop. It is in-repo but standalone: it shares patterns with celilo, and
consumes celilo's alerts, but does not import `@celilo/*` at runtime and does not
require celilo to function.

The name follows the project's water family (celilo — Celilo Falls on the
Columbia). A wellspring is where you go to find the source.

> **Addresses in this document are observations from one machine on one day**,
> recorded as evidence. They are not canonical, MUST NOT appear in code, tests,
> or fixtures, and MUST NOT be read as defining any zone. Per the project's
> terminology rules, roles (`gateway`, `configured resolver`, `overlay-supplied
> resolver`) are the durable names.

## The founding observation

A read-only survey on 2026-08-04 produced this state:

```
DHCP offered      : two nameservers (gateway + carrier)
Wi-Fi configured  : a third, unrelated address — manual override, date unknown
Overlay           : one of three VPN profiles connected
                    injects a supplemental resolver, domain-scoped,
                    at an order value OUTRANKING the configured resolver
Default route     : owned by the tunnel interface
```

Probing the overlay-supplied resolver at increasing depth:

| depth | probe | result |
|---|---|---|
| L3 | ICMP echo | ✅ reply |
| L4 | TCP connect :53 | ✅ "succeeded" |
| L7 | DNS query for the domain it is scoped to | ❌ **empty answer** |

Two green rungs above a dead service. The configured resolver, by contrast,
answered correctly at L7. So the operator's effective DNS was: an override they
had forgotten, shadowed by an overlay resolver that returns nothing.

This is the design brief in one data point. Everything below follows from it.

## Decision: the ladder, with suppression borrowed from alerting

Findings are not a flat list. Each rung is an ancestor of those above it, and a
failure at rung *N* mechanically explains failures at *N+1…*. Presenting thirty
facts and letting the operator infer the causal order is the failure mode of
every existing tool in this space.

celilo's `alerting` spec already solves this exact problem for a different
topology:

> *"The system SHALL suppress an alert when another alert is firing whose target
> is an ancestor of it in the deployment topology (`zone → system → module →
> check-item`). … Suppressed alerts SHALL still be recorded and listed, so the
> full blast radius is visible, but SHALL NOT notify and SHALL NOT escalate."*

wellspring adopts the mechanism, the key grammar (`<source>:<target>[/check:
<name>]`), and the three-way distinction between **ack**, **suppress**, and
**silence**, substituting a network topology:

```
  link → address → gateway → overlay → resolver → resolution
                                     → transit → captive → app → fleet
```

Two properties are load-bearing and inherited deliberately:

- **Suppressed findings remain visible, with their suppressor named.** This is
  better than hiding or dimming them: the operator sees the one thing to fix
  *and* the full extent of what it accounts for, which is how you build
  confidence that the diagnosis is right.
- **A grace window before a finding is considered actionable.** A laptop's
  network posture flaps constantly — Wi-Fi roams, DHCP renews, tunnels
  re-handshake. Without a grace window an ambient view is unreadable.

Not inherited: escalation policies and notification transports. There is one
operator and they are sitting at the machine.

## Decision: three-depth reachability is the core primitive

Every reachability question resolves to a depth, and the **disagreement between
depths carries the diagnosis**:

| L3 ICMP | L4 connect | L7 protocol | interpretation |
|---|---|---|---|
| ✅ | ✅ | ✅ | healthy |
| ✅ | ✅ | ❌ | **service misconfigured** — reachable, not working |
| ✅ | ❌ | — | port filtered (local `pf` / app firewall / remote policy) |
| ❌ | ✅ | ✅ | **ICMP filtered. Healthy. Not a fault.** |
| ❌ | ❌ | — | routing failure or host down |
| ✅ | ✅ | ⚠ wrong | captive intercept — everything "succeeds", nothing works |

Row 2 is the founding observation. Row 4 is why ICMP must never gate anything:
plenty of networks drop ICMP entirely and work perfectly, and a tool that leads
with `ping` reports them as broken.

Consequence for implementation: **no rung may conclude reachability from ICMP
alone.** ICMP is recorded as one input to a depth verdict, never as the verdict.

L7 probes speak the real protocol — DNS queries with rcode and latency, TLS
handshake with chain verification, HTTP with status and body assertion. For DNS
this means `/usr/bin/dig` rather than a hand-rolled resolver: it is in the macOS
base install, and it exposes rcode, `+tcp`/`+notcp`, timing, and truncation for
free. Writing a DNS packet encoder to avoid a base-OS binary would be more code
and worse output.

Tool availability was verified on the target platform: `dig`, `host`, `nc`,
`traceroute`, `curl`, `arp`, `route`, `netstat`, `ifconfig`, `scutil`,
`networksetup`, `ipconfig`, `socketfilterfw`, `pfctl` are all present in the base
macOS install. No Homebrew dependency is introduced.

## Decision: overlay truth has three sources, and they disagree

The survey's most instructive result. The route table showed the tunnel owning
the default route — an unambiguous full-tunnel claim. But probing egress identity
through the tunnel and bound to the physical interface returned the *same* public
address, because the tunnel terminates at the operator's own premises and exits
via the same carrier either way.

So:

```
  route table          →  what the tunnel CLAIMS to carry
                          always available; states intent, not behavior
  egress identity      →  where traffic ACTUALLY exits
                          ambiguous when tunneling to your own premises
  handshake + counters →  whether bytes actually MOVE
                          unambiguous — and unavailable for GUI-managed tunnels
```

wellspring reports all three and names their disagreement rather than picking a
winner. "Route table claims full tunnel; egress identity cannot distinguish
tunneled from untunneled traffic (tunnel terminates on the same carrier);
handshake age unavailable — tunnel is GUI-managed" is a *complete and honest*
answer. Collapsing that into a single green check would be a lie.

### The GUI-WireGuard blind spot

`wg show` was verified to return empty on the target machine. Tunnels created by
the WireGuard macOS app are `com.wireguard.macos` Network Extension
configurations with no `/etc/wireguard` presence, so the CLI cannot see them.

| signal | GUI app | `wg-quick` |
|---|---|---|
| up/down, profile name | ✅ `scutil --nc list` | ✅ |
| routes claimed | ✅ `netstat -rn` | ✅ |
| **latest handshake** | ❌ | ✅ |
| **rx/tx counters** | ❌ | ✅ |
| peer endpoint, AllowedIPs | ❌ | ✅ |
| toggle without sudo | ✅ | ❌ |
| on-demand rules, survives reboot | ✅ | ❌ |

Latest-handshake age is the single highest-value VPN health signal and the one
the GUI withholds. A stale-handshake tunnel presents as fully healthy — interface
up, routes installed, `scutil` reporting Connected — while passing no traffic.

**The migration is a prerequisite of this change**, at the operator's direction.
Tunnels move from the WireGuard app to `wg-quick`-managed configuration before
the overlay rung is built, so the rung can rely on handshake age and byte
counters being present rather than treating their absence as the normal case.

Two consequences are accepted deliberately:

- **Toggling a tunnel now requires privilege.** `scutil --nc start|stop` drives
  app-managed tunnels without sudo; `wg-quick up|down` does not. The helper's
  `vpn-up` / `vpn-down` verbs therefore move from convenience to necessity, and
  between the migration and §8 landing, tunnel toggling is a manual
  `sudo wg-quick` invocation.
- **On-demand rules and reboot persistence are lost.** The app reconnects on its
  own; `wg-quick` does not.

The blind-spot finding is nonetheless retained as a requirement. It costs almost
nothing, it guards against a tunnel drifting back to app management, and it keeps
the overlay rung honest if a second GUI-managed tunnel is ever added: absent
handshake data must be reported as absent, never as health.

## Decision: standalone, in-repo, no `@celilo/*` at runtime

wellspring lives at `apps/wellspring` beside `apps/celilo` and compiles via
`bun build --compile` to one binary.

Rejected: adding `celilo net doctor` as a subcommand. It would have bought the
audit framework for free, but:

- It grows a laptop-diagnostics surface on a fleet orchestrator.
- It couples a tool needed **when celilo is unreachable** to celilo's release
  cadence and its database.
- A broken network is exactly when `bun install` cannot run. A diagnostic tool
  must not depend on the thing it diagnoses.

The finding shape and the Ink TUI patterns are **copied**, not imported.
Importing `DriftFinding` would bring a fleet-drift vocabulary (`drift`,
`blocked`, module subjects) into a tool whose subjects are network layers.

## Decision: the fleet rung reads celilo's alerts; nothing flows back

celilo already runs monitors over the fleet, with suppression already applied.
Re-probing fleet endpoints from the laptop would produce worse data and more
code. The fleet rung therefore reads `alerts list --json` over the existing
remote API and caches the result.

The flow is **one-directional by requirement, not by omission**. wellspring's
findings fire precisely when the network is broken, which is precisely when
celilo is unreachable — a reporting path that is inert exactly when it has
something to report. wellspring keeps a local alert store and notifies locally.

This yields the discriminator the operator actually lacks:

| rungs 1–9 | celilo alerts | verdict |
|---|---|---|
| green | firing | the fleet, not you |
| red at rung *N* | unreachable | you, or the path — fix rung *N* |
| green | reachable, quiet | the application, not the network |
| red at rung *N* | firing | fix rung *N* first; you cannot trust what you cannot reach |

Requires a remote-API grant for `alerts list` against the wellspring principal.

## Decision: offline is the design center, so expectations are cached

Anything wellspring needs to know that lives elsewhere — the fleet's alert state,
the roster of expected endpoints — is fetched opportunistically while reachable
and written to a local cache. Probes run against the cache. A stale cache is
reported with its age; it is never an error, and its absence degrades the fleet
rung to "unknown" rather than failing the run.

## Decision: privileged actions go through a root-owned helper

Some remediations require root. The naive sudoers entry is a serious
vulnerability:

```
  # REJECTED
  <user> ALL=(root) NOPASSWD: /usr/sbin/networksetup *, /sbin/pfctl *
```

Argument wildcards in sudoers are routinely bypassable, and `pfctl -f <file>`
loads an arbitrary ruleset — passwordless root by another name. Worse, naming the
`ws` binary itself in a NOPASSWD rule would mean that anything able to write that
file (it lives in a user-writable path) obtains root.

The shape:

```
  /usr/local/libexec/ws-helper      root:wheel 0755   ← not user-writable
  /etc/sudoers.d/wellspring         root:wheel 0440
      <user> ALL=(root) NOPASSWD: /usr/local/libexec/ws-helper
```

with these properties:

1. The helper is a **separate file** from `ws`, root-owned, and not writable by
   group or other. The installer refuses if it cannot establish this, and `ws`
   re-verifies ownership and mode on every run — a helper that has become
   user-writable is a live vulnerability, not a warning.
2. The sudoers entry names **no arguments and no wildcards**. All validation
   happens inside the helper.
3. The helper **never invokes a shell.** Verbs dispatch through `execve` with
   argument arrays. There is no string to escape and therefore no escaping bug.
4. The verb set is **closed and small**: `dns-set <service> <ip…|Empty>`,
   `vpn-up <name>`, `vpn-down <name>`, `pf-show`. Each validates its arguments
   against a strict pattern and against live system state (the service must
   appear in the current service list; the tunnel name must match a config file;
   addresses must be literals).
5. **`pf` is read-only.** `pfctl -sr`/`-si` are exposed; `-f`, `-e`, `-d`, and
   flush are not. Arbitrary root-level firewall control is not a reasonable price
   for a button pressed twice a year — those remediations are printed.
6. VPN toggling via `scutil --nc start|stop` requires no privilege and therefore
   never touches the helper. Only `wg-quick` control does.

Residual risk, stated rather than buried: this is a permanent passwordless-root
path on the machine, and its safety rests entirely on the helper's argument
validation and file ownership. That is why the helper is small, shell-free, and
directly tested — including negative tests for injection and for a
user-writable helper.

`/etc/sudoers.d` exists on the target platform. The installer MUST verify that
`/etc/sudoers` actually includes it (the include directive is not readable
without privilege, so it cannot be confirmed in advance) and MUST validate the
generated file with `visudo -c -f` before installing it. A malformed sudoers file
can lock the operator out of `sudo` entirely.

## Decision: every action records its inverse

Before any mutation, wellspring records the prior value and the exact invocation
that restores it. The undo stack persists across runs.

This is what makes remediation buttons defensible. The risk in changing DNS on a
network you are already lost on is not the change — it is having no way back.
With a recorded inverse, the worst case is a round trip.

## Deferred

**The journal.** Recording posture over time, keyed by a location fingerprint
(SSID + BSSID + gateway MAC — `arp -n <gateway>` supplies the third), enabling
"what changed?" and "what worked here last time?".

Deferred because the objection to it is correct: a journal only knows what it
observed, and without a daemon it observes sparsely. It could not have answered
*when* the DNS override in the founding observation was set. Meanwhile the check
that **catches** that override — configured versus DHCP-offered — is entirely
stateless. The highest-value checks do not need history, so history can wait
until something is populating it continuously.

**The ambient daemon**, and its notification surface. `herdr` exposes
`notification show` and `pane run`/`pane split` over its socket API, so both a
live pane and change-triggered notifications are thin shells over `ws watch` and
`ws --json`. Building `--json` in this change keeps every one of those options
open at no cost, which is the actual reason to defer rather than decide.
