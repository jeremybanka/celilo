# wellspring menu bar — UAT (§1–§3)

Working document for the `wellspring-menubar` change. Delete it when accepted.

## ⚠ Do this first: make sure the installed `ws` is current

The plugin runs the **installed** `ws`, never the one in `dist/`, because it
lives in SwiftBar's plugin folder and must not assume a checkout exists. A `ws`
predating `--menubar` ignores the flag and prints its ordinary report — so:

```bash
cd apps/wellspring
bun run build
sudo install -o root -g wheel -m 0755 dist/ws /usr/local/bin/ws
sudo install -o root -g wheel -m 0755 dist/ws-helper /usr/local/bin/ws-helper
```

Then set this for the rest of the document — it is SwiftBar's plugin folder,
which it asked you for on first run, not an environment variable it exports:

```bash
export SWIFTBAR_PLUGIN_FOLDER="$HOME/.swiftbar"     # or wherever you pointed it
```

## Scope

**Built:** all of §1–§4 — `ws --quick`; four icon states with `clear`/`partial`
distinct; `ws --menubar`; `ws remediate <finding-key>`; `ws undo` as a menu
item; the surfaces gate; and the SwiftBar plugin itself.

**Not built:** §5 (periodic evaluation feeding the store, atomic writes) and §6
(changeset, close-out).

## Baseline, 2026-08-05, on the hotspot

```
full    4.78s
quick   0.25s          6 rungs evaluated, 7 skipped, 3 actions offered
menubar 19 lines, 6 clickable rows, title `●`
```

---

## A. The quick tier

### A1. It is fast

```bash
cd apps/wellspring
time ./dist/ws
time ./dist/ws --quick
```

- [ ] Quick is roughly 20× faster (~0.2s vs ~4.7s)

### A2. It works with the network OFF

**Turn Wi-Fi off**, then:

```bash
time ./dist/ws --quick
```

- [ ] Completes in about the same time as with Wi-Fi on
- [ ] Still reports link/address/resolver/overlay findings
- [ ] Does NOT hang or slow down — nothing in this tier waits on a network

That timing is the real evidence: a tier that probed would take *longer* with
the network down, not the same.

Turn Wi-Fi back on.

### A3. It still catches configuration faults

```bash
./dist/ws --quick --json | jq -r '.findings[].key'
```

- [ ] The resolver precedence finding is present
- [ ] The VPN up/down status is present
- [ ] Any DHCP-divergence finding is present
- [ ] Remediations are offered (`.actions` is not empty)

The point of the split is that the *cheap* tier catches what has actually bitten
you. If something here is missing that you'd want in a per-minute tick, that is
the most useful finding you can give me.

---

## B. Coverage honesty — **the headline**

This is the requirement everything else bends around. A green icon over
unevaluated rungs is the failure the whole tool exists to prevent.

### B1. A quick tick with no recent full run is `partial`, not `clear`

```bash
rm -f ~/.local/state/wellspring/findings.json
./dist/ws --menubar --quick | head -3
```

- [ ] Title line is **`◐`** (partial), NOT `●`
- [ ] The next line says how many rungs were NOT evaluated
- [ ] It says the full ladder has never run

### B2. After a full run it becomes `clear`

```bash
./dist/ws >/dev/null
./dist/ws --menubar --quick | head -3
```

- [ ] Title is now **`●`**
- [ ] The summary names how long ago the full ladder ran

### B3. And it goes back to `partial` when that goes stale

The window is 10 minutes. Either wait, or check the boundary is real:

```bash
./dist/ws --quick --json | jq -r '.lastFullRunAt'
```

- [ ] Non-null, and a quick tick did NOT erase it
      (that was a real bug — every mutator used to drop it, which would have
      pinned the icon to `partial` forever with no error anywhere)

### B4. The two verdict lines read differently

```bash
./dist/ws --quick | sed -n '2,5p'
./dist/ws | sed -n '2,4p'
```

- [ ] The quick one names the rungs it did NOT run
- [ ] Neither says a bare "No failing rung."

---

## C. The SwiftBar output

```bash
./dist/ws --menubar --quick
```

- [ ] Line 1 is the icon glyph, optionally followed by the failing rung's name
- [ ] `---` separates the title from the menu
- [ ] Findings appear with their `↯` / `✎` / blank marker
- [ ] Suppressed findings are dimmed (`color=#808080`) and name their suppressor
- [ ] The footer offers **Undo last action**, **Run the full ladder**, **Open ws watch**

### C1. Only `↯` rows are clickable

```bash
./dist/ws --menubar --quick | grep '↯' | grep -c 'bash='
./dist/ws --menubar --quick | grep '✎' | grep -c 'bash='   # expect 0
```

- [ ] Every `↯` row has `bash=`; no `✎` row does
- [ ] `✎` rows still show the command in a `--` submenu line

### C2. Keys with spaces are quoted

macOS service names contain spaces, so a finding key can too. Unquoted, a click
would split the key and fire a different — or partial — action.

```bash
./dist/ws --menubar | grep 'param1=' | head -3
```

- [ ] Every `param1=` value is wrapped in double quotes

### C3. It always exits 0

```bash
./dist/ws --menubar --quick >/dev/null; echo $?
```

- [ ] `0`, even with faults present. SwiftBar treats a non-zero exit as a broken
      plugin and shows its own error instead of ours — which would hide the very
      fault the icon exists to report.

---

## D. The plugin, in the actual menu bar

### D1. Install it

```bash
brew install --cask swiftbar          # it asks for a plugin folder on first run
cp swiftbar/wellspring.1m.sh "$SWIFTBAR_PLUGIN_FOLDER/"
chmod +x "$SWIFTBAR_PLUGIN_FOLDER/wellspring.1m.sh"
```

- [ ] A glyph appears in your menu bar within a minute
- [ ] Clicking it shows findings, not SwiftBar's own error text

If SwiftBar shows `⚠` with "does not support --menubar", you skipped the
reinstall at the top of this document. That is the guard working.

### D2. **The menu is fast, always** — the headline for §4

Open the menu, watch the icon, then leave it alone for two minutes.

- [ ] The menu is populated **immediately** on open — no beat, no spinner
- [ ] The scheduled ticks are **not** perceptible, and your Wi-Fi does not wake
- [ ] The icon is `◐` once the last full ladder is over ten minutes old, and the
      first menu line says how many rungs went unevaluated

Prove it directly if you want, by running the plugin the way SwiftBar does —
every reason should be equally fast, including the one that used to be slow:

```bash
P="$SWIFTBAR_PLUGIN_FOLDER/wellspring.1m.sh"
time SWIFTBAR_PLUGIN_REFRESH_REASON=Schedule "$P" | head -2
time SWIFTBAR_PLUGIN_REFRESH_REASON=MenuOpen "$P" | head -2
time SWIFTBAR_PLUGIN_REFRESH_REASON=Whatever "$P" | head -2
```

- [ ] All three ≈ 0.2s

Then take the expensive path deliberately:

- [ ] **Run the full ladder** returns after a few seconds and the icon goes `●`
- [ ] The first menu line now reads "full ladder — every rung evaluated" or
      names an age in minutes

Opening the menu used to run the ladder itself, and on a broken network — the
only time anyone clicks the icon — that is up to the whole 30s budget, because
every probe runs to its timeout. Fast and partial beats slow and complete for a
surface you glance at.

### D3. It refuses a binary that cannot answer it

Worth doing once, because this guard was written for a real failure: a stale
`ws` took `--menubar`, **ignored it, printed its ordinary report, and exited 0**.
An exit code proves nothing here.

```bash
mkdir -p /tmp/fakebin
printf '#!/bin/sh\necho hello\n' > /tmp/fakebin/ws && chmod +x /tmp/fakebin/ws
PATH=/tmp/fakebin:$PATH "$SWIFTBAR_PLUGIN_FOLDER/wellspring.1m.sh"; echo "exit=$?"
rm -rf /tmp/fakebin
```

- [ ] It prints `⚠`, names the path, and says to rebuild
- [ ] `exit=0` — a non-zero exit would make SwiftBar hide our message behind
      its own

### D4. It finds `ws` under SwiftBar's minimal PATH

SwiftBar does not run plugins with your login shell's environment, so a bare
`command -v ws` is not enough on its own.

```bash
env -i HOME="$HOME" PATH=/usr/bin:/bin "$SWIFTBAR_PLUGIN_FOLDER/wellspring.1m.sh" | head -2
```

- [ ] A real menu, not the "not installed" message — the fallback found
      `/usr/local/bin/ws` without help from `$PATH`

### D5. Clicking a remediation works from the menu

Read the warning on section E first — the same one applies.

- [ ] A `↯` row is clickable; a `✎` row is not
- [ ] Clicking one refreshes the menu afterwards
- [ ] **Undo last action** appears and reverses it

---

## E. Remediation and undo

> ### ⚠ Do this on home wifi, not a hotspot
>
> Bringing `wg-local` up rewrites the configured resolver to `10.0.10.13` on
> **every** network service. Off your home LAN that resolver is unreachable and
> your internet stops — which is what happened four times during development.
> On the home LAN it costs nothing.
>
> **Skip section E entirely if you are not on home wifi.** Everything above is
> safe anywhere.

### E1. A non-existent key is refused

```bash
./dist/ws remediate 'nope:x/check:y'; echo $?
```

- [ ] `no remediation for …`, exit `1`, nothing changed

### E2. A real remediation runs, and states its way back

```bash
./dist/ws --json | jq -r '.actions | keys[]'
./dist/ws remediate 'overlay:wg-local/check:available'
```

- [ ] Reports what it did AND the recorded inverse
- [ ] `sudo wg show` shows the tunnel, with a handshake

### E3. **The unverified one** — does it persist?

```bash
sleep 30
ifconfig utun4 | head -1
```

- [ ] The tunnel is still up 30s later

This is the open question in the whole change. A tunnel was seen vanishing
seconds after `ws remediate` started it; I diagnosed a process-group cause and
added `detached: true` — then it turned out **you** were shutting it down each
time to get your internet back, which explains every observation I had. There
may never have been a bug. This is the test that settles it, and it is the one
thing in §3 that no unit test can cover.

### E4. Undo reverses it, cleanly

```bash
./dist/ws undo
ifconfig utun4 2>&1 | head -1
networksetup -getdnsservers Wi-Fi
```

- [ ] The tunnel is down
- [ ] Your resolver is back to what it was before E2

The last one matters: `wg-quick`'s `del_dns` only restores on a **clean**
teardown. A tunnel killed untidily leaves every service pointing at a resolver
that is gone — which is what happened to your Belkin and Thunderbolt services
during development.

### E5. `wg show` through the helper

```bash
sudo -n /usr/local/libexec/ws-helper wg-show      # no password prompt
./dist/ws --json | jq -r '.findings[] | select(.rung=="overlay") | .title'
```

- [ ] With a tunnel up, `ws` reports handshake age rather than the blind spot
- [ ] With `--quick`, it reports the blind spot and says **"this was a QUICK
      run"** — it must NOT tell you to install a helper you have installed

---

## F. The surfaces still agree

```bash
./dist/ws --json | jq -r '.findings[].key' | sort > /tmp/a
./dist/ws --menubar | grep -oE '\[[a-z]+\] .*' | wc -l
bun test src/surfaces.test.ts
```

- [ ] The menu lists the same findings as `--json`
- [ ] The surfaces test passes

---

## What I want back

For anything wrong: what you ran, what it printed, what you expected.

Most valuable, in order:

1. **The icon claiming coverage it does not have** — a `●` where it should be
   `◐`, or a quick run reading like a full one
2. **A clickable row that should not be** — anything mutating with no recorded
   way back
3. **A finding missing from the quick tier** that you would want in a
   per-minute tick
4. **E3's answer**, whichever way it goes — it decides whether the tunnel
   remediations can be trusted from a menu at all
