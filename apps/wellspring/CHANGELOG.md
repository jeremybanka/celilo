# @celilo/wellspring

## 0.2.1

### Patch Changes

- 198f598: The fleet rung names the alerts instead of counting them.

  `Every local rung passes and celilo is reporting 2 alert(s) — the problem is the
fleet, not this machine` told an operator to stop looking here and gave them
  nowhere to look instead. The alerts were already fetched, counted, and thrown
  away, so answering "which two?" meant opening another tool for data wellspring
  was holding. celilo writes its `message` to be read — `signal: no successful
backup recorded (schedule: daily)` — and the whole fix is to stop discarding it:

  ```
  ! [fleet] Every local rung passes and celilo is reporting 1 alert(s) — …
      Nothing on this machine is failing, and celilo's own monitors are firing.
        [critical] signal: no successful backup recorded (schedule: daily)
      Stop looking here — these are on the fleet.
  ```

  They are listed under `fix-lower-rung-first` too, so an operator who clears the
  local fault does not have to re-run to find out what was waiting behind it.

  Two things found while doing it:

  - **The count and the verdict described different sets.** The title counted
    every alert including the ones celilo had already explained by another, while
    the verdict counted only the unexplained — so "3 alert(s)" could sit above one
    real problem. Both now read the same filtered list, and the suppressed ones
    are accounted for in a clause rather than silently dropped.
  - **`FleetAlert.target` was a phantom field.** celilo has never sent it and
    nothing read it; it could only mislead the next person writing against the
    type. Removed.

## 0.2.0

### Minor Changes

- ac9e500: Add a macOS menu bar surface for `wellspring`, via a SwiftBar plugin.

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
  persisted _before_ the mutation runs.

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

- 5f1ff31: Add `wellspring` (binary `ws`) — a standalone macOS network diagnostic that
  reports findings as a ladder rather than a dashboard, so a failing rung explains
  what sits above it instead of leaving the operator to infer the causal order.

  This is Phase 1 §1–§3 of the `wellspring-network-doctor` change: the package
  skeleton, the three-depth reachability primitive, and the overlay / resolver /
  resolution rungs.

  The load-bearing claim is that `ping` is the least trustworthy signal in network
  diagnosis in **both** directions — it succeeds for hosts whose service is dead
  and fails for healthy hosts that drop ICMP. So reachability is probed at L3
  (ICMP), L4 (transport connect) and L7 (a real protocol exchange), and the
  disagreement between depths is the diagnosis. No rung may reach a reachability
  verdict from the L3 result alone; a test enforces that structurally.

  Also has no runtime dependency on `@celilo/*` — enforced by a test, since a
  diagnostic that depends on the thing it diagnoses is useless exactly when it is
  needed.

  Completes Phase 1: all ten ladder rungs plus posture, the suppression pass
  (a failing lower rung explains and suppresses the faults above it, which stay
  listed and name their suppressor), a grace window so a Wi-Fi roam is not
  reported as a fault, a local ack/silence/resolve store, and three output
  surfaces — `ws`, `ws --json` and `ws watch` — that all derive from one
  evaluation, with a test that fails if they start to disagree.

### Patch Changes

- ad5600f: §5 — the grace window is fed by the tick, and the files it writes cannot tear.

  A fault is not actionable until it has persisted for the grace window, so a
  Wi-Fi roam is not reported as something to fix. That rule is only worth having
  if something observes while nobody is looking — otherwise every fault is
  freshly-seen at the exact moment the operator goes looking, and the tool says
  "too early to tell" about a fault that has been there an hour. The menu bar's
  per-minute tick is that observer and is the same `runReport`, so §5.1 falls out
  of the tick being the plugin's only tier. `src/observation.test.ts` covers it
  rather than assuming it: a fault matures across ticks with no interactive run
  anywhere in the sequence, `firstSeen` survives later observations, and a
  suppressed fault never matures however long it waits.

  **Atomic writes (§5.2).** Every file wellspring keeps is a whole JSON document
  that is only ever replaced — written with a `writeFileSync` that truncates the
  destination and then writes into it, so a reader arriving between the two gets
  half a document. The per-minute tick made that reachable, and it fails silently
  in the worst direction: `loadStore` treats an unparseable store as an EMPTY one,
  so a tear discards every `firstSeen` and restarts every grace window with
  nothing reporting it. One `writeAtomic` (temp file + `rename`) now serves all
  three files that had this shape — the findings store, the undo stack and the
  fleet cache — rather than only the one the task named.

  Its test asserts the property rather than racing two writers and hoping: a
  reader holding the file open still reads the old contents _whole_, and the
  destination gets a new inode instead of being written into. Both assertions go
  red against `writeFileSync`, which is the point of writing them that way.

  **The test suite was writing the operator's real store.** `runReport` saves
  unconditionally, so every test that evaluated a fixture machine folded that
  fixture's findings into `~/.local/state/wellspring/findings.json` —
  `gateway:192.0.2.1/check:l2`, a TEST-NET-1 address that exists nowhere but in
  `test-fixtures/`, was found sitting in the real store on the development
  machine. A unit test could start the grace window for a fault on a real network.
  Fixed at the root: `WELLSPRING_STATE_DIR`, pointed at a temp directory by a
  `bunfig.toml` preload, so no test has to remember — including one written next
  year.
