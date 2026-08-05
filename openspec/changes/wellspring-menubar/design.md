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

So: the quick tier is the ONLY thing the menu bar runs — on the tick and on
open alike. The full ladder was originally wired to open, and that was wrong in
the case that matters: on a broken network every probe runs to its timeout, so
the menu took up to the whole 30s budget to appear, and a broken network is the
only reason anyone clicks the icon. It is an explicit menu item instead.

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
- **A tick must never mutate.** It records observations. Mutations happen only
  when the operator selects one.

## Decision: mutation from the menu, but ONLY where an inverse is recorded

The first draft of this design forbade mutation from the menu entirely, on the
grounds that a menu item is one click with no confirmation. That was the wrong
line, and the operator's reason for rejecting it is the right one: **this is
meant to replace the WireGuard GUI**, whose entire value is toggling a tunnel in
one click. A menu bar item that cannot do the one thing the app it replaces
does is not a replacement.

Revisiting what §9's confirm gate is actually for shows the line is elsewhere.
The safety property is **not** the prompt — it is that the inverse is captured
and persisted *before* the mutation runs, and that the action refuses to run if
that record cannot be written. The prompt is a second layer over the first.

And the `↯` / `✎` distinction already encodes exactly the right split:

- **`↯` — an inverse was captured.** Reversible, with a recorded way back and
  `ws undo` to take it. These are clickable from the menu.
- **`✎` — no inverse could be captured.** These stay non-clickable and are
  presented as a command, exactly as §9.3 requires. Nothing changes here.

`vpn-up` and `vpn-down` sit squarely in the first group and always will: the
inverse of bringing a tunnel up is bringing it down, it is capturable without
reading anything, and no state is destroyed either way. `dns-set` is clickable
only when the prior resolvers were readable — which is precisely the case where
there is something to restore.

Two properties this arrangement has that the GUI does not:

- Every toggle is recorded with its inverse, so `ws undo` reverses the last one.
  The WireGuard app has no undo at all.
- The helper re-verifies its own ownership and mode before every call, so a
  click cannot become a privilege escalation if the helper file has been
  tampered with since install.

`ws undo` is therefore a first-class menu item, not an afterthought: one click
to act, one click to reverse, which is the whole reason clicking is acceptable.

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
