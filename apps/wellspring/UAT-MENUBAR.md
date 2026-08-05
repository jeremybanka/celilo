# wellspring menu bar — UAT (§1–§3)

Working document for the `wellspring-menubar` change. Delete it when accepted.

## ⚠ Read first: you cannot install this in SwiftBar yet

**§4 is not built.** There is no plugin file and no install path, so nothing
appears in your menu bar. What §1–§3 deliver is the machinery underneath: the
quick tier, the coverage model, the SwiftBar-format renderer, and the
click-to-remediate entry point.

So this UAT is about **reading `ws --menubar`'s output and checking the
behaviour behind it**, not about looking at a menu. If the output is right, the
plugin file is a thin wrapper over it.

## Scope

**Built:** `ws --quick`; four icon states with `clear`/`partial` distinct;
`ws --menubar`; `ws remediate <finding-key>`; `ws undo` as a menu item; the
surfaces gate extended.

**Not built:** §4 (the plugin file, install path, README) and §5 (the periodic
evaluation feeding the store, atomic writes).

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

## D. Remediation and undo

> ### ⚠ Do this on home wifi, not a hotspot
>
> Bringing `wg-local` up rewrites the configured resolver to `10.0.10.13` on
> **every** network service. Off your home LAN that resolver is unreachable and
> your internet stops — which is what happened four times during development.
> On the home LAN it costs nothing.
>
> **Skip section D entirely if you are not on home wifi.** Everything above is
> safe anywhere.

### D1. A non-existent key is refused

```bash
./dist/ws remediate 'nope:x/check:y'; echo $?
```

- [ ] `no remediation for …`, exit `1`, nothing changed

### D2. A real remediation runs, and states its way back

```bash
./dist/ws --json | jq -r '.actions | keys[]'
./dist/ws remediate 'overlay:wg-local/check:available'
```

- [ ] Reports what it did AND the recorded inverse
- [ ] `sudo wg show` shows the tunnel, with a handshake

### D3. **The unverified one** — does it persist?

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

### D4. Undo reverses it, cleanly

```bash
./dist/ws undo
ifconfig utun4 2>&1 | head -1
networksetup -getdnsservers Wi-Fi
```

- [ ] The tunnel is down
- [ ] Your resolver is back to what it was before D2

The last one matters: `wg-quick`'s `del_dns` only restores on a **clean**
teardown. A tunnel killed untidily leaves every service pointing at a resolver
that is gone — which is what happened to your Belkin and Thunderbolt services
during development.

### D5. `wg show` through the helper

```bash
sudo -n /usr/local/libexec/ws-helper wg-show      # no password prompt
./dist/ws --json | jq -r '.findings[] | select(.rung=="overlay") | .title'
```

- [ ] With a tunnel up, `ws` reports handshake age rather than the blind spot
- [ ] With `--quick`, it reports the blind spot and says **"this was a QUICK
      run"** — it must NOT tell you to install a helper you have installed

---

## E. The surfaces still agree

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
4. **D3's answer**, whichever way it goes — it decides whether the tunnel
   remediations can be trusted from a menu at all
