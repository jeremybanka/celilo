## Why

`ws` answers "what do I look at next", but only when you remember to run it.
Every fault it found on its first day of use — a forgotten DNS override, an
overlay resolver silently outranking it, a tunnel that had gone down without
saying so, `wg-quick` reverting a hand-set resolver every two seconds — was
found *after* the operator had already lost time to it. The tool was right and
late.

A menu bar item makes the ladder ambient. The obvious implementation is also the
wrong one: poll the whole ladder on a timer and you generate continuous ICMP,
TCP and HTTPS to third parties forever — battery, traffic, and a standing
privacy signal, for a machine that is usually fine.

The way out is that **the ladder is not uniformly expensive**. A full run takes
~4.6s and four rungs leave the machine. But the rungs that caught all four of
those faults are pure configuration reads costing milliseconds and no network at
all. So the cheap half can tick, and the expensive half can wait until asked.

## What Changes

- **A `quick` evaluation** — the rungs answerable from `SystemState` alone, with
  no probe that leaves the host. Available as `ws --quick` and as the basis for
  the menu bar's periodic tick. Useful on its own: a sub-second `ws`.
- **`ws --menubar`** — the same `Report`, rendered in SwiftBar's plugin format.
  One more surface over one evaluation, so it cannot disagree with `ws`,
  `ws --json` or `ws watch`.
- **A SwiftBar plugin** that runs the quick evaluation — on the one-minute tick
  and on open alike, via `<swiftbar.refreshOnOpen>true</swiftbar.refreshOnOpen>`
  — so the menu is always immediate. The full ladder is a menu item, not a
  side effect of opening the menu.
- **Rungs split into their state-only and probing halves** where they are
  currently mixed. Four already are (`linkFindings`, `addressFindings`,
  `resolverRung`, `overlayFindings`); `gateway` mixes an ARP-cache read with
  depth probes and needs separating. `posture` runs only local commands and is
  quick despite being async.
- **The icon states what it has actually evaluated.** A quick tick has not
  looked at transit, captive, app, resolution or fleet, and the icon must not
  imply otherwise — the whole tool exists to stop "not evaluated" reading as
  "green".

## Capabilities

### New Capabilities

- `wellspring-menubar`: an ambient macOS menu bar surface for the ladder, with a
  cheap periodic tier and a full on-demand tier.

### Modified Capabilities

- `wellspring`: gains a quick evaluation mode and the coverage metadata needed
  to report it honestly.

## Non-Goals

- **No notifications.** `design.md` deferred the ambient daemon deliberately,
  and a one-minute tick makes it newly *feasible* without making it *decided*.
  What is worth interrupting an operator for is a separate question, and
  answering it badly is how a tool gets muted.
- **No mutation without a recorded inverse.** `↯` remediations — the ones whose
  way back was captured — ARE clickable, because this is meant to replace the
  WireGuard GUI and a one-click toggle is the thing it replaces. `✎` ones, whose
  inverse could not be captured, stay non-clickable and are shown as a command.
  §9.3's line is preserved; it just turns out to sit at "is there a way back",
  not at "is there a prompt".
- **No native app.** No Xcode, no signing, no notarization, no bundle. SwiftBar
  renders an executable's stdout; that is the entire integration.
