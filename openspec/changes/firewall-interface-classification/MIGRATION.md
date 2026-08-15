# Migrating the live firewall onto interface classification

**Status:** draft for review. Nothing here has been run against the fleet.

## Context

`openspec/changes/firewall-interface-classification` is implemented and green on
the rig. §13 is the live rollout, and it is the operator's to run. This document
is the thing §13 assumes exists and does not: a written account of what state the
live box is actually in, and what each possible state does on first contact.

Two properties make this worth writing down rather than discovering:

1. **e2e always starts from an empty database.** It can only ever prove things
   about state that current code writes. The live firewall's state was written by
   older code, and that gap is exactly what produced celilo#626 — a green suite
   over a defect that only existed in the installed base.
2. **Recording the baseline arms automatic isolation.** From that moment an
   interface celilo cannot attribute is disabled without asking. On celilo-mgr
   the interface most likely to be unattributable is `wg0`, which is the
   operator's way back in.

A second question arrived alongside: the operator's existing WireGuard client may
stop working when celilo takes ownership of the tunnel. That turns out to be
largely already handled, and the parts that are not are named below.

## User's vision

- A short **read-only pre-flight** before §13.1: a handful of commands and a
  decision table, not a script that changes anything.
- The wireguard module should produce an **initial client config**, persist it,
  and **prove the tunnel can come up and go down again**, possibly as a
  health check.

## What is already true (verified in code, not assumed)

The tunnel-adoption path is genuinely implemented, and it is careful. Worth
stating precisely, because it removes most of the "my client will break" risk:

| Concern | What the code does | Where |
|---|---|---|
| Server identity changes, so every client's `PublicKey` is wrong | The server key is **adopted** from an existing `wg0.conf` rather than regenerated | `buildEnsureKeyCommand` |
| Existing peers are wiped by celilo's rendered config | With `peers` empty in module config, existing `[Peer]` blocks are **carried over verbatim** | `buildApplyTunnelCommand`, `hasDeclaredPeers` false |
| Applying config drops the session carrying the deploy | `wg syncconf` applies the delta **without** tearing the interface down; `wg-quick up` runs only when the interface is absent | `buildApplyTunnelCommand` |
| An unparseable config reaches a live interface | Validated with `wg-quick strip` into a staging file before `mv` | same |

So an existing client keeps working **provided module config agrees with the
running tunnel**. That is the real hazard, and it is narrow:

- `server_address` and `listen_port` are rendered into the body from config. A
  value that disagrees with the running tunnel changes the interface underneath
  a client that is not expecting it.
- `client_subnet` drives the declaration and the trusted-source registration.
- `peers` must be left **empty** on the adoption deploy. Populating it with a
  partial list silently drops every peer not in it.

## Measured on the live fleet, 2026-08-15

The matrix below was written before anyone looked. Then we looked, and the answer is the cell
that needs the most care — not the one §13.1 predicts.

**Every interface on `briq` is attributable. There are zero alien interfaces.**

| interface | address(es) | declared network |
|---|---|---|
| `vlan192` | 192.168.0.254, .253, .252, .151 | `internal` |
| `vlan10` | 10.0.10.1 | `dmz` |
| `vlan20` | 10.0.20.1 | `app` |
| `vlan30` | 10.0.30.1 | `secure` |
| `vlan120` | 10.0.120.1 | `secure-mgmt` |
| `wg0` | 10.255.255.1 | `control-plane-vpn` |

`network.control-plane-vpn.subnet` is already set at `10.255.255.0/24`, so `wg0` classifies as
that network's leg rather than as alien. `wg1` no longer exists: it was retired 2026-08-07 and
its config renamed `wg1.conf.retired-20260807`, so `wg-quick@wg1` cannot restart it.

### What that changes about §13

§13.1 says to expect a REFUSAL naming one unaccounted interface. **There will be no refusal.**
The firewall is in the no-baseline + fully-declared cell: the first converge succeeds and
RECORDS A BASELINE, which arms automatic isolation from that moment.

So §13.4's caution — *"do this with a console or internal-zone path available"* — belongs at
**§13.1**. The step described as a safe read-only look is the step that arms enforcement.

### §13.2 is optional for THIS rollout, but it is not pointless

§13.2 exists to "deploy `wireguard`, which declares `network.control-plane-vpn.subnet`". That
subnet is already declared, so the stated reason is satisfied and `wg0` classifies without it.
The converge does not need it.

It has a different value the plan does not mention, though. **The VPN currently does not work
from outside**: the port-forward for the listen port is not installed on the `axon` edge
device. Deploying the module would call `exposeService`, which delegates up the firewall chain
and installs that forward — so it is the plausible fix for external VPN access, not merely
bookkeeping.

Against that: it deploys onto a live, in-use, hand-managed tunnel through the ADOPTION path
(server key adopted rather than regenerated, existing `[Peer]` blocks preserved when `peers` is
empty), and that path has never once run in the rig. The operator has accepted that risk
knowingly.

Recommendation: run the iptables rollout first and treat adopting the tunnel as a separate
decision on a separate day, ideally after `networks-are-declared-not-written` lands. Do it with
LAN access available, since external VPN access is the thing being repaired and cannot be the
fallback path.

### Do not trust `celilo firewall interface list` for this

It classifies from `machine.interfaces`, the table captured once at `machine add` and never
refreshed. The converge reads the box live. On `briq` today they disagree in both directions:
the stored table still lists the retired `wg1`, and omits `vlan120` entirely. An operator
reading the command would be told the converge will refuse; it will not. Verify against the box
(`ip -o addr show scope global`) until that is fixed.

## Design decisions

### D1 — The pre-flight is read-only, and its output is a decision, not a diff

Three reads, no writes:

```bash
celilo system config get network.control-plane-vpn.subnet   # declared or not?
celilo module config get iptables interface_baseline        # baseline or not?
ssh <fw> 'wg showconf wg0'                                  # what is actually running
```

Those answer the only three questions that change the outcome. The table below
is the whole decision.

### D2 — The state matrix, and the intended outcome for each

`B` = a baseline is recorded. `D` = `network.control-plane-vpn.subnet` is
declared and contains `wg0`'s address.

| | Declared (D) | Not declared |
|---|---|---|
| **Baseline (B)** | `wg0` attributes → converge proceeds. **Isolation is already armed.** | `wg0` is alien and NOT in the baseline → **`wg0` IS DISABLED.** The dangerous cell. |
| **No baseline** | Converge proceeds and **records a baseline**, arming isolation one step earlier than §13 assumes | Converge **REFUSES**, names `wg0`, applies nothing. This is what §13.1 predicts |

Two cells differ from what §13 currently assumes:

- **B + not-declared is the cell to avoid entirely.** Nothing in §13 stops you
  entering it, because §13 was written assuming no baseline exists. If the live
  firewall already carries a baseline from an earlier converge, deploying
  classification before declaring the VPN subnet disables `wg0` on first
  converge, with no refusal and no prompt.
- **no-baseline + declared** is benign but *arms isolation at 13.1*, not at 13.4.
  §13.4 says "do this with a console or internal-zone path available". If this
  cell applies, that warning belongs at 13.1 instead.

**Recommendation:** make the pre-flight's first job to establish `D` before
anything else. Declaring the network is free, reversible, and moves every row of
the table into a safe cell. Concretely: deploy `wireguard` (§13.2) **before**
§13.1, inverting the current order.

That is a change to an approved plan, which is why it is a recommendation here
rather than an edit to `tasks.md`.

### D3 — celilo holds credentials for a validation identity only

**Decided by the operator: celilo may hold control-plane credentials for the
validation/test account, and for nothing else.**

That draws the line in a good place, and it is narrower than either option I
originally offered. Two distinct identities, with different rules:

| Identity | Private key | Held by celilo |
|---|---|---|
| **Validation peer** — celilo's own, used to prove the tunnel works | generated by celilo | **Yes**, as an encrypted secret |
| **Operator / human peers** — laptops, phones | generated by the human, or on the host | **No.** celilo stores the public key as a peer record and nothing else |

The blast radius is a single identity that exists to be tested with, can be
revoked by removing one peer record, and can be rotated on a schedule without
coordinating with a human. A database compromise exposes a credential whose only
purpose is running a health probe, not the operator's own access.

It also gives the validation peer a property the operator's peer must never
have: celilo may bring it up and tear it down freely, because nobody is using it.

### D4 — The validation peer is a CLIENT probe, and never touches the server

**Correcting an error in the first draft of this document.** I assumed verifying
the tunnel meant cycling `wg0` on the VPN host, and built a careful argument
about arming a restore before the teardown and refusing to run as a health
check. That argument was answering the wrong question.

The WireGuard **server** runs on the firewall (`host_ip`). celilo-mgr is a
**client**. A validation peer is a separate client identity with its own keypair
and its own client-side interface, so bringing it up and down exercises the whole
path and disturbs nothing: the server's `wg0` is never touched, no established
session is interrupted, and the operator's laptop does not notice.

That removes the danger I was designing around, and it changes the health-check
answer from no to yes. A synthetic client that dials in on a schedule, proves it
can reach something through the tunnel, and disconnects is a canary — the same
shape as the ACME and DNS probes elsewhere in the fleet. It is strictly better
evidence than anything measurable on the server, because it traverses the real
path from outside rather than inspecting local state.

What it should assert, in order of strength:

1. the client interface comes up from a celilo-generated config;
2. a handshake completes against the endpoint — proving the firewall's DNAT, the
   listen port, and the server key all still line up;
3. a service in a managed zone answers **through** the tunnel — proving the
   trusted-source reach rules are rendered and effective;
4. the client tears down cleanly.

**Endpoint: decided — the probe dials the INTERNAL address, not the public one.**
Hairpin NAT will not work on this fleet, so a probe from celilo-mgr cannot reach
the public endpoint. Rather than pretend otherwise, the probe uses the internal
address and its claims are scoped to match.

What that costs, stated plainly so nobody later reads more into a green probe
than it earns:

| Proven by an internal-endpoint probe | NOT proven |
|---|---|
| The tunnel comes up from a celilo-generated config | The firewall's DNAT for the listen port |
| A handshake completes: the server key and listen port line up | That anything on the public internet can reach the endpoint at all |
| Reach rules for the VPN subnet are rendered and effective | The public A record, if one is published |

The missing column needs a vantage outside the fleet, and a dedicated VPS is the
eventual answer. Until then the honest position is that the probe tests the
tunnel and the reach, not the ingress. The e2e rig already covers the public
path, so the gap is in continuous monitoring rather than in the change itself.

**On whether reach is testable at all from celilo-mgr.** A fair objection: the
management server can already reach the whole fleet, so what does reaching a
service "through the tunnel" prove? The answer is the **source address**. The
probe binds to the validation peer's tunnel interface, so packets leave with a
`client_subnet` source and the firewall matches the VPN's reach rule — not
whatever mgmt's own address is permitted. mgmt's privileges attach to mgmt's
address and are not in play. So the probe does test the VPN's rules
specifically, provided it binds to the interface; a probe that merely `curl`s a
service while a tunnel happens to be up tests nothing.

### D5 — `peers: []` means two different things, and one of them is a back door

`buildApplyTunnelCommand` branches on `peers.length > 0`, and the manifest
declares `default: []`. So "I have said nothing about peers" and "I want zero
peers" arrive as the same value and cannot be told apart. Three consequences:

- **The last peer cannot be revoked.** There is no way to express an empty peer
  set; celilo preserves whatever is running.
- **Adoption never ends.** Every deploy with empty config re-adopts from the box,
  so the box stays the source of truth permanently. That is the inverse of the
  principle the firewall converge is built on, where the registry is
  authoritative precisely so that what is running cannot quietly define what
  should be running.
- **A hand-added peer is preserved and never reported.** On the admin VPN an
  undeclared peer is an unaccounted-for route into the control plane. It is the
  same shape as an alien interface one layer up, except that celilo re-renders it
  faithfully on every deploy rather than flagging it.

**Recommendation: import on adoption.** The first deploy reads the running peers
and writes them into module config; from then on config is authoritative and
`[]` means zero. This is the same mechanism as the operator's "save the initial
config" request, and it resolves the overload rather than documenting it:

- a hand-added peer becomes visible drift instead of silent preservation;
- revocation becomes expressible;
- the handover from box-owned to celilo-owned happens once, explicitly, instead
  of never.

The import must record public keys and allowed IPs only. Private keys stay where
D3 puts them.

### D6 — Where peers come from, once something else manages them

The operator's stated direction is a `wireguard-manager` with a web interface,
authenticated, reachable from `internal` and the VPN but not the internet, where
a human allocates their own keypair. That is out of scope here, but the
**interface** between it and this module should be settled now, because it
decides whether D5's import-on-adopt is a stepping stone or a dead end.

It is a stepping stone, and the shape already exists.

**Not a REST API.** celilo's mechanism for one module handing data to another is
**capabilities**, and a REST endpoint would be a second, parallel path celilo
cannot see: absent from the dependency graph, so deploy ordering, pause cascades
and the capability-ABI audit all miss it; needing its own authentication; and
with staleness nothing detects. A capability is versioned, typed, injected, and
already has the provider-absent-so-degrade pattern.

**Polling is a timer hook, not a poller.** `refresh_registrations` already runs
on a 15-minute cycle for exactly this purpose. The manager does not push; the
wireguard module re-reads and re-renders on a timer, which is the same shape.

**Authority follows the trusted-source pattern**, which solved this precise
problem for the firewall: a BASE set from module config, unioned at render time
with a live read from a store the provider writes. Applied here:

```
rendered peers = operator-declared peers (module config)
               ∪ manager-supplied peers  (capability, read at render time)
```

Closed-world, so anything on the box outside that union is drift and can be
reported — which is what D5 buys and what a `wireguard-manager` would otherwise
quietly undo.

Two constraints carried from elsewhere in celilo, both learned expensively:

- **Records, never a rendered blob.** The manifest already insists on this and
  says why: peers are `{name, public_key, allowed_ips, enabled}` so something
  other than an operator can supply them. The extension point was designed in.
- **Store nothing that should be re-derived.** `dns_registrations` deliberately
  holds no address, because a stored copy is one careless read away from becoming
  an instruction again (celilo#626). A peer record should hold the public key and
  allowed IPs and nothing that could be re-derived from the box.

So D5 is compatible with that future and is a prerequisite for it: import-on-adopt
is what moves authority off the box, and a manager module then becomes one more
contributor to a union that is already authoritative — rather than a third party
arguing with a box that still thinks it owns the answer.

## Implementation plan

Nothing here is started; it is sequenced for review.

1. Pre-flight document (D1/D2) as an operator-facing runbook, with the three
   reads and the table. No code.
2. Recommend inverting §13.1 and §13.2 in `tasks.md`, with the reason. Operator's
   call, since the plan is approved.
3. Adoption pre-check: a read of the running `wg showconf` against module config,
   reporting any disagreement in `server_address`, `listen_port` or `peers`
   before the deploy rather than after. This is the thing that would actually
   break the operator's existing client, and it is currently unguarded.
4. Import running peers into config on the adoption deploy (D5), which is also
   what makes the "initial config" durable.
5. Validation peer: celilo-generated keypair, private key as an encrypted
   secret, public key registered as a peer record (D3).
6. Client-side probe using the validation peer (D4), at install and as a health
   check. Prove the hairpin question on the rig first.
7. Health check gains the probe plus `wg-quick strip` validity and handshake
   recency, alongside the existing four.

## Testing strategy

- **Adoption**, on the rig: bring up a tunnel with a peer *before* celilo owns
  it, deploy the module with `peers` empty, and assert the server public key is
  unchanged and the pre-existing peer is still present. This is the property the
  operator is relying on and nothing currently tests it.
- **Disagreement detection**: module config naming a different `listen_port`
  than the running tunnel is reported before anything is applied.
- **The dangerous cell (B + not-declared)** cannot be built by a normal deploy,
  because a clean converge only records a baseline when everything attributes.
  It requires seeding a baseline that predates the declaration — legacy state no
  current code path can produce, which is the documented carve-out for seeding,
  and it must carry a comment saying so.
- **D4's guard**: connected-over-`wg0` is detected and the cycle is skipped.

## Critical files

- `modules/wireguard/scripts/wireguard-config.ts` — `buildEnsureKeyCommand`,
  `buildApplyTunnelCommand`; adoption and the `syncconf` path live here
- `modules/wireguard/scripts/on_install.ts` — ordering, declaration, exposure
- `modules/wireguard/scripts/health-check.ts` — the four existing checks
- `modules/iptables/scripts/interface-checks.ts` — `assessInterfaces`; the
  baseline branch that decides refuse-versus-isolate
- `openspec/changes/firewall-interface-classification/tasks.md` — §13
