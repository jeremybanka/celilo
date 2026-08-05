---
'@celilo/wellspring': minor
---

Add a macOS menu bar surface for `wellspring`, via a SwiftBar plugin.

The design question was cost. Polling the full ladder every minute means
continuous ICMP, TCP and HTTPS to third parties forever, on a laptop that is
usually fine — so evaluation is split in two. A **quick tier** (`ws --quick`)
reads only local state: no packet leaves the host, and it runs in about 0.2s
against the full ladder's ~5s. The scheduled tick uses it; opening the menu runs
the full ladder.

That split is affordable because every fault this tool has actually found was a
configuration disagreement — a forgotten resolver override, an overlay resolver
outranking the configured one, a tunnel silently down — all visible without
sending anything.

The cost is a claim the icon must not make. A tick has not looked at transit,
captive, app, resolution or fleet, so there are **four** icon states, not three:
`✗ fault`, `! warn`, `● clear` and `◐ partial` — the last meaning "everything
evaluated passed, but only the cheap tier has run". `clear` and `partial` differ
in shape rather than colour, because a menu bar renders by theme. A green icon
over unevaluated rungs is precisely the failure this tool exists to prevent.

Menu rows are clickable where — and only where — the remediation has a recorded
inverse (`↯`); `✎` findings show their command for the operator to run. This
reuses Phase 1's action machinery unchanged, including that the inverse is
persisted *before* the mutation runs.

Also: `ws` now exits 2 on an unrecognised flag. A stale install took `--menubar`,
ignored it, printed its ordinary report and exited 0 — which in a plugin is the
full ladder every minute and an unreadable menu, with nothing saying why. Since
an exit code could not have caught that, the plugin verifies it received a menu
rather than trusting that it did.
