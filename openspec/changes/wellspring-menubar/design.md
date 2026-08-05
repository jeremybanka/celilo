# wellspring menu bar — design

## Context

`ws` is complete through Phase 2 and correct, but it is a thing you run. The
faults it found in practice were all present for hours before anyone asked it.
The question is how to make it ambient without making it costly or dishonest.

> Measurements below were taken on one machine on 2026-08-05 and are recorded as
> evidence, not as constants.

## Decision: two tiers, because the ladder is not uniformly expensive

A full run measured **4.6s**, and four rungs leave the machine. Polling that on
a timer would mean continuous ICMP/TCP/HTTPS to `1.1.1.1`, `8.8.8.8`,
`example.com`, `api.ipify.org` and an ssh probe to celilo — forever, on a laptop
that is usually fine.

But the split is not even close to even:

| rung | quick? | what it costs |
|---|---|---|
| link | ✅ | `ifconfig` — a local read |
| address | ✅ | `ifconfig` + `ipconfig getsummary` |
| gateway (config) | ✅ | route table + **ARP cache read** |
| gateway (probe) | ❌ | ICMP/TCP to the gateway |
| overlay (config) | ✅ | `scutil --nc`, `netstat`, `wg show` |
| overlay (egress) | ❌ | HTTPS to a third party, twice |
| resolver | ✅ | `scutil --dns`, `networksetup`, `ipconfig` |
| resolution | ❌ | `dig` to every resolver |
| transit / captive / app | ❌ | leaves the machine by definition |
| posture | ✅ | `socketfilterfw`, `pfctl` — local commands |
| fleet | ❌ | ssh to celilo |

**Every fault this tool has actually caught lives in the quick column.** The
forgotten DNS override, the overlay resolver outranking it, the tunnel silently
down, `wg-quick` reverting a hand-set resolver — all of them are pure
configuration disagreements, and all are free to check. That is not a
coincidence: `design.md` already observed that the highest-value checks are
stateless, which is why the journal was deferred. The same property is what
makes a cheap tick worth having.

So: the quick tier ticks the icon every minute; the full ladder runs on open.

### Consequence: rungs must separate state from probes

Four already do — `linkFindings`, `addressFindings`, `resolverRung` and
`overlayFindings` are pure over `SystemState`. `gateway` is the one that mixes
them, and `overlay`'s egress probe is already a separate function. The split is
therefore a small refactor, not a redesign, and it is worth doing for its own
sake: a rung whose configuration reasoning is separable from its I/O is easier
to test, which is why the ones that already split have the best tests.

## Decision: the icon may never imply coverage it does not have

This is the requirement everything else bends around.

A quick tick has not looked at transit, captive, app, resolution or fleet. If a
green icon meant "fine" it would be asserting five rungs it never ran — the
exact failure the whole tool is built against, reintroduced at the one surface
the operator glances at most often and reads fastest.

So the icon has **four** states, not three:

| icon | means |
|---|---|
| fault | an unsuppressed fault in what was evaluated |
| warn | a warning, or something that could not be established |
| clear | everything evaluated passed **and the full ladder ran recently** |
| partial | everything evaluated passed, but only the quick tier has run |

`clear` and `partial` are visually distinct. The menu always names which rungs
the current state covers and when the full ladder last completed.

The alternative — one "ok" state — was rejected because it makes the common case
a lie by omission. An operator who has learned that green means "wellspring
checked" would be wrong most of the time, and would find out during an outage.

## Decision: the periodic tick feeds the store

§5.4's grace window needs a finding to have been *observed continuously*, and
today the store only advances when someone runs `ws`. A one-minute tick is what
makes the grace window mean what it says, and it is the first thing in this tool
that observes rather than samples.

Two consequences to handle rather than discover:

- **Concurrent writers.** The tick and an interactive `ws` can write the store at
  once. It is a small JSON file with last-write-wins semantics, and the loss is
  bounded (a `lastSeen` timestamp, or one `firstSeen` reset). Write atomically —
  temp file plus rename — so a torn file is impossible; do not add locking for a
  loss this small.
- **A tick must never mutate.** It records observations. Actions require the
  confirm gate.

## Decision: no mutation from the menu

SwiftBar can make a menu item run a command, so the `↯` remediations *could* be
one click. They will not be.

§9.3 exists because a mutation with no recorded way back must not be one
keypress, and §9's confirm gate states the inverse before running it. A menu
item is one click with no confirm and no visible inverse — strictly worse than
the TUI path it would bypass. Clicking a remediable finding opens `ws watch`
instead, where the existing gate applies.

This costs one keystroke and preserves the property the whole section was for.

## Decision: SwiftBar, not a native app

SwiftBar renders an executable's stdout and supports both a filename refresh
interval and `<swiftbar.refreshOnOpen>true</swiftbar.refreshOnOpen>` — verified
against its documentation, which describes the latter as refreshing "on click,
before presenting the menu". That is exactly the two-tier shape, with no code on
our side to schedule anything.

Rejected: a native `NSStatusItem` app. The UI is the easy part; the cost is a
Swift toolchain inside a Bun monorepo, code signing, notarization, an Apple
Developer subscription, bundle packaging and an update mechanism — roughly 20×
the effort to buy a nicer icon and a dependency-free install. If the tool is ever
distributed to someone who will not `brew install --cask swiftbar`, revisit it
then; the `--menubar` formatter is the reusable part either way.

## Deferred

**Notifications.** A one-minute tick makes change-triggered notification
feasible for the first time, and `herdr` already exposes `notification show`.
But the interesting question is not how to send one, it is which changes deserve
to interrupt someone — and a tool that gets that wrong is muted, permanently,
after about three bad notifications. The grace window is the beginning of an
answer, not the whole of one. Left where `design.md` left it.

**A live icon for the expensive rungs.** Not possible without paying for them.
If transit or fleet failures ever need to be ambient, that is a daemon decision,
not a menu bar one.
