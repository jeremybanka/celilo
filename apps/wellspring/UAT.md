# wellspring — UAT, Phase 1 complete (§1–§6)

Working document for acceptance-testing PR #574. Delete it when the phase is
accepted; it is not long-lived documentation.

## Scope

**Built:** the depth primitive, all ten ladder rungs plus `posture`, the
suppression pass, the grace window, the local ack/silence/resolve store, and
three surfaces — `ws`, `ws --json`, `ws watch`.

**Not built:** the fleet rung (§7, reads celilo's alerts), the privileged
helper (§8), actions/undo (§9).

**An unbuilt rung must report as *not evaluated*, never as green.** If this tool
ever implies a rung passed when it never ran, that is a P1 defect and the most
valuable thing you could find.

## Setup

```bash
cd apps/wellspring
bun run build          # -> dist/ws
./dist/ws              # report
./dist/ws --json       # structured findings
./dist/ws watch        # live TUI (needs a real terminal)
```

Exit code is `1` when any finding is a fault, `0` otherwise.

State lives at `~/.local/state/wellspring/findings.json` (`0600`). It holds only
first/last sighting plus ack/silence/resolve — the one piece of history the tool
keeps, and what makes the grace window possible. Deleting it is safe and resets
the window.

## Before you start: things that look wrong and are not

1. **`wg-local` always shows a blind-spot warning.** `wg show` needs root. Until
   §8 ships a `wg-show` read verb, an unprivileged run genuinely cannot read
   handshake age. A permanent warning on a healthy tunnel is the honest answer —
   *provided it names permission as the cause.* If it ever blames GUI management
   again, that IS a bug.
2. **Your DNS override is attributed to `wg-quick`, at `info`.**
3. **`bridge0 is idle`** is `info`. An unused interface is normal.
4. **The gateway verdict reads `transport-only`.** It answered ICMP and a port,
   but no protocol probe applies to a router. Insufficient evidence is reported
   as insufficient, not as health.

**Restore command if an experiment leaves DNS wrong:**

```bash
sudo wg-quick down wg-local     # restores the pre-tunnel resolvers
```

## Baseline, 2026-08-04, `wg-local` up, at home

15 findings, exit `0`, `rootCause: null`, 0 suppressed, 0 actionable.

```
info  link        link:bridge0/check:carrier
info  link        link:en0/check:carrier
info  address     address:en0/check:assignment
info  gateway     gateway:192.168.0.1/check:l2
info  gateway     gateway:192.168.0.1/check:reachable
info  overlay     overlay:utun4/check:route-claim
warn  overlay     overlay:wg-local/check:inspectable
info  resolver    resolver:effective/check:precedence
info  resolver    resolver:Wi-Fi/check:dhcp-divergence
info  resolution  resolution:10.0.10.13/check:answers
info  transit     transit:offnet/check:reachable
info  captive     captive:probe/check:intercepted
info  app         app:https://example.com/check:tls
info  posture     posture:application-firewall/check:state
info  posture     posture:packet-filter/check:state
```

---

## A. The surfaces

### A1. Coverage is stated honestly

```bash
./dist/ws | head -3
```

- [ ] Names exactly which rungs ran, and says the fleet rung is not built
- [ ] Leads with `FIX THIS FIRST` or `No failing rung.`

### A2. `--json` and the report agree

```bash
./dist/ws --json | jq '.findings | length'
./dist/ws | grep -c '/check:'
```

- [ ] Same count
- [ ] `jq 'keys'` shows `findings, generatedAt, rootCause, rungsEvaluated, version`
- [ ] Each finding carries `rung`, `key`, `severity`, `suppressedBy`, `actionable`

### A3. `ws watch` — **I could not verify this; it needs a real terminal**

```bash
./dist/ws watch
```

- [ ] Renders, and the list matches `./dist/ws`
- [ ] `↑`/`↓` (or `j`/`k`) moves the cursor
- [ ] `space` shows per-depth evidence (L3/L4/L7 separately, plus the verdict),
      and `space` again backs out
- [ ] `enter` on a `↯` finding ARMS it — the screen names the inverse it will
      record — and a second `enter` runs it; `esc` cancels without acting
- [ ] `enter` on a finding with no remediation says so rather than doing nothing
- [ ] `r` re-probes, `q` quits
- [ ] Suppressed findings render dimmed and marked, not hidden
- [ ] Piping it (`./dist/ws watch | cat`) falls back to the static report with a
      message rather than throwing

### A4. Keys are stable

```bash
./dist/ws --json | jq -r '.findings[].key' | sort > /tmp/k1
./dist/ws --json | jq -r '.findings[].key' | sort > /tmp/k2
diff /tmp/k1 /tmp/k2 && echo STABLE
```

- [ ] No difference; no timestamps, indices or `utunN` in any key

---

## B. The central claim — depth disagreement

### B1. A reachable-but-not-answering resolver

> **Bring the tunnel DOWN first.** While a `wg-quick` tunnel with a `DNS =` line
> is up, its route monitor re-applies the tunnel's resolver every 2 seconds, so
> a hand-set resolver is reverted within seconds and the experiment silently
> does nothing.

```bash
sudo wg-quick down wg-local
networksetup -getdnsservers Wi-Fi                                     # expect 192.168.0.151
sudo networksetup -setdnsservers Wi-Fi 192.168.0.151 192.168.0.253    # .253 unused
networksetup -getdnsservers Wi-Fi                                     # CONFIRM both
./dist/ws | grep -B2 -A4 '192.168.0.253'
```

- [ ] `192.168.0.253` is a **fault**
- [ ] The verdict distinguishes *port filtered* / *unreachable* / *misconfigured*
      — it must NOT just say "down"
- [ ] `192.168.0.151` is still healthy
- [ ] Evidence names all three depths and which failed first

Restore:

```bash
sudo networksetup -setdnsservers Wi-Fi 192.168.0.151
sudo wg-quick up wg-local
```

### B2. A resolver is judged by its answers

```bash
./dist/ws | grep -A3 resolution
```

- [ ] Asked `example.com A` (the fair general question)
- [ ] AND `lunacycle.net` — the zone `10.0.10.13` actually serves
- [ ] A public resolver is never faulted for a private zone it never claimed

---

## C. The ladder — suppression

**This is the headline feature of this phase.** The point is that one failure
collapses a page of consequences into a single thing to fix.

### C1. Kill the link, watch the ladder collapse

Turn Wi-Fi **off** (and unplug any adapter), then:

```bash
./dist/ws
```

- [ ] `FIX THIS FIRST` names a **link** or **address** finding, not DNS
- [ ] Findings above it say `SUPPRESSED — explained by <key>`
- [ ] They are **still listed** — the blast radius stays visible, not hidden
- [ ] The suppressor named is the *lowest* failing rung
- [ ] `posture` findings are NOT suppressed
- [ ] Exit code is `1`

```bash
./dist/ws --json | jq -r '.rootCause.key, ([.findings[]|select(.suppressedBy!=null)]|length)'
```

Turn Wi-Fi back on.

### C2. A healthy finding above a failure is not hidden

- [ ] With something failing low, any rung still reporting `info` above it is
      shown unsuppressed. "Transit works while the gateway is down" is
      surprising and worth seeing.

### C3. The grace window

```bash
rm -f ~/.local/state/wellspring/findings.json
# turn Wi-Fi off, then immediately:
./dist/ws --json | jq -r '[.findings[]|select(.actionable)]|length'   # expect 0
# wait 30s, re-run:
./dist/ws --json | jq -r '[.findings[]|select(.actionable)]|length'   # expect >0
```

- [ ] A brand-new fault is not actionable (the machine may be mid-roam)
- [ ] After 30s continuous observation it is

### C4. ack / silence / resolve stay distinct

Not yet exposed as CLI verbs — the store is built (§5.5) but `ws ack` and
friends are §9. Inspect directly:

```bash
jq . ~/.local/state/wellspring/findings.json | head -20
```

- [ ] `firstSeen` does not move on repeated runs (otherwise grace never elapses)
- [ ] File mode is `0600`

---

## D. Not crying wolf

Every one of these is normal on a healthy machine and must not be a fault.

- [ ] An idle interface (`bridge0`) → `info`, not a fault
- [ ] A gateway with no open port → not a fault
- [ ] A gateway that drops ICMP but answers otherwise → not a fault
- [ ] `pfctl` unreadable → reported as **unknown**, never as "no rules"
- [ ] The application firewall being enabled → context, never a fault
- [ ] One off-net target down → not an outage (two are probed)

---

## E. Runs without the network it diagnoses

### E1. Offline

Turn Wi-Fi off:

```bash
time ./dist/ws
```

- [ ] Completes well inside the 30s budget, does not hang, does not crash
- [ ] Failures reported as failures, never as silence

### E2. No celilo dependency

```bash
grep -rn "from '@celilo/" src/ --include='*.ts' --include='*.tsx'   # expect nothing
bun test src/gates.test.ts
```

- [ ] No runtime import; the gate test passes

### E3. The binary is the deliverable

```bash
rm -rf dist && bun run build && ./dist/ws --json > /dev/null && echo OK
```

- [ ] Builds and runs. (This broke silently once already when Ink was added —
      tsc, biome and every test stayed green. CI now builds and runs it.)

---

## What I want back

For anything wrong: what you ran, what it printed (including the `key` line),
what you expected instead.

Most valuable findings, in order:

1. **A rung reporting health it did not verify** — the failure the whole design
   exists to prevent
2. **A remediation that would do damage if you ran it** — three of these were
   found and fixed during this phase
3. **A cause misattributed** — right that something is wrong, wrong about why
4. **Suppression hiding something you needed**, or naming the wrong suppressor
5. Wording that buries the thing you should look at first
