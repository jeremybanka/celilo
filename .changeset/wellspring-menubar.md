---
'@celilo/wellspring': minor
---

Add a macOS menu bar surface for `wellspring`, via a SwiftBar plugin.

The design question was cost. Polling the full ladder every minute means
continuous ICMP, TCP and HTTPS to third parties forever, on a laptop that is
usually fine — so evaluation is split in two. A **quick tier** (`ws --quick`)
reads only local state: no packet leaves the host, and it runs in about 0.2s
against the full ladder's ~5s. **Every menu bar run uses the quick tier** — the
tick and the open alike. The full ladder was first wired to the open and that
was wrong in the only case that matters: on a broken network every probe runs to
its timeout, so the menu took up to the whole 30s budget to appear, and a broken
network is the only reason anyone clicks the icon. It is an explicit **Run the
full ladder** menu item instead, and `ws remediate` now derives its action from
a quick run too, so clicking a `↯` row acts in about a third of a second rather
than re-running the ladder first.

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

Two things this surface exposed, both fixed here:

- A menu row that was coloured but not clickable emitted `color=orange` **as
  part of its label**, because the param was appended without SwiftBar's `|`
  separator. That is what every warning line looked like in the menu.
- The fleet rung gave `celilo --remote … alerts list --json` a 4s budget. That
  call measures 4.8s, 6.7s, 4.8s against a celilo answering perfectly well —
  ssh plus the CLI's start-up on the far side — so the rung reported "celilo did
  not answer in time" permanently over a reachable fleet. A timeout below the
  operation's floor is not a budget; it is an unconditional failure wearing a
  plausible message.

And one honesty fix the quick-only menu bar made visible: the unreadable-tunnel
blind spot is reported at `info` when the quick tier is the reason it was not
read. The quick run already states what it skipped; saying it a second time as a
`warn` pinned the icon to `!` permanently on a healthy machine, over a
remediation reading "Nothing to fix".

`ws watch` adopts lazygit's key grammar: **`space` inspects** — drill into a
finding's evidence, and back out with the same key — and **`enter` acts**,
arming the selected remediation so a second `enter` confirms it. The keys are
split on purpose: the one that shows you things can never change anything, and
the one that changes things does nothing on its own. `esc` cancels. (`a` is
gone; `y` still confirms.)

`bun run reinstall` (or `bun run wellspring:reinstall` from the repo root)
rebuilds and replaces an installed wellspring — both binaries and the SwiftBar
plugin — in one command with one `sudo`.

Finally, the reason that unreadable-tunnel blind spot fired on machines where
the tunnel was demonstrably carrying traffic: `wg-quick` records a tunnel's
logical name in `/var/run/wireguard/<logical>.name`, which is `0400 root:daemon`
— so unprivileged the real-interface mapping was always empty. A full run then
read a fresh handshake through the helper, keyed it to `utun4`, and reported
`wg-local` as never inspected, in the same report. Both FILENAMES are listable
(`wg-local.name`, `utun4.sock`), and where exactly one of each is unpaired there
is only one pairing they can have, so the mapping no longer needs privilege.
Two unreadable tunnels at once stay unmapped: guessing there could attribute one
tunnel's health to the other.

That also makes two overlay finding keys stable across reboots that were not —
they carried the `utun` number, which shifts with the order tunnels came up.

