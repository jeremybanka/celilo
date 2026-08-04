# wellspring — UAT, Phase 1 §1–§3

Working document for acceptance-testing PR #574. Delete it when the phase is
accepted; it is not long-lived documentation.

## What is in scope

Built: the **depth primitive** and the **overlay**, **resolver** and
**resolution** rungs.

Not built: link / address / gateway / transit / captive / app / posture rungs
(§4), suppression (§5), the real report and `ws watch` (§6), fleet (§7), the
privileged helper (§8), actions/undo (§9).

**An unbuilt rung must report as *not evaluated*, never as green.** If you ever
see this tool imply a rung passed when it was never run, that is a P1 defect and
the most important thing you could find in this pass.

## Setup

```bash
cd apps/wellspring
bun run build          # -> dist/ws
./dist/ws              # rendered report
./dist/ws --json       # structured findings
```

## Before you start: two things that look wrong and are not

1. **`wg-local`'s handshake will always show a blind-spot warning.** `wg show`
   needs root (`/var/run/wireguard/utun4.sock` is `root:daemon 0600`). Until §8
   ships a `wg-show` read verb, an unprivileged `ws` genuinely cannot read
   handshake age. A permanent warning on a healthy tunnel is the honest answer,
   not a bug — *provided it names permission as the cause.* If it blames GUI
   management, that IS a bug (it was, and was fixed).

2. **Your DNS override is attributed to `wg-quick`, at `info`.** While the
   tunnel is up, every service's resolver is `10.0.10.13` because `wg-quick`
   rewrote them. That is expected and reverts on `wg-quick down`.

**Restore command, if any experiment below leaves DNS wrong:**

```bash
sudo wg-quick down wg-local     # restores the pre-tunnel resolvers
# or, explicitly:
sudo networksetup -setdnsservers Wi-Fi 192.168.0.151
```

---

## Baseline as of 2026-08-04, `wg-local` up

Five findings, exit `0`, no faults. If your run differs, something changed on the
machine — establish what before treating it as a tool defect:

```
overlay:utun4/check:route-claim
overlay:wg-local/check:inspectable
resolver:effective/check:precedence
resolver:Wi-Fi/check:dhcp-divergence
resolution:10.0.10.13/check:answers
```

---

## Test cases

### 1. Baseline — the report is truthful about its own coverage

```bash
./dist/ws
```

- [ ] Header names exactly which rungs ran, and says the others are not built
- [ ] Every finding carries a rung, a key, and evidence
- [ ] Nothing claims a rung passed that was not evaluated

### 2. Structured output agrees with the report

```bash
./dist/ws --json | jq '.findings | length'
./dist/ws | grep -c '/check:'
```

- [ ] Same count, same keys, same severities

### 3. Exit code

```bash
./dist/ws >/dev/null; echo $?
```

- [ ] `1` if any finding is a `fault`, `0` otherwise

### 4. Finding keys are stable across runs

```bash
./dist/ws --json | jq -r '.findings[].key' | sort > /tmp/ws-keys-1
./dist/ws --json | jq -r '.findings[].key' | sort > /tmp/ws-keys-2
diff /tmp/ws-keys-1 /tmp/ws-keys-2 && echo STABLE
```

- [ ] No difference. Keys must not contain timestamps, indices, or `utunN`

### 5. The blind spot tells the truth

```bash
sudo wg show        # you CAN see the handshake as root
./dist/ws | grep -A2 inspectable
```

- [ ] `ws` says it cannot read it, and blames **permission**, not GUI management
- [ ] It does not tell you to migrate a tunnel that is already `wg-quick`-managed
- [ ] Routes are still reported for that tunnel — the blind spot does not swallow
      the evidence that does exist

### 6. **The central claim** — a reachable-but-not-answering resolver

This is the one that matters.

> **Bring the tunnel DOWN first.** While a `wg-quick` tunnel with a `DNS =` line
> is up, its backgrounded route monitor re-applies the tunnel's resolver on
> every routing event and re-arms every 2 seconds — so any hand-set DNS is
> reverted within seconds and the experiment silently does nothing. (Confirmed
> the hard way: the first version of this test appeared to show a `ws` bug and
> was actually `wg-quick` stomping the change.)

```bash
sudo wg-quick down wg-local
networksetup -getdnsservers Wi-Fi        # expect: 192.168.0.151, restored
```

Now add a bogus second resolver alongside the working one, so name resolution
keeps working throughout:

```bash
sudo networksetup -setdnsservers Wi-Fi 192.168.0.151 192.168.0.253   # .253 = unused LAN address
networksetup -getdnsservers Wi-Fi        # CONFIRM both are set before continuing
./dist/ws | grep -B2 -A3 '192.168.0.253'
```

- [ ] `192.168.0.253` is reported as a **fault**
- [ ] The verdict distinguishes *port filtered* / *unreachable* / *misconfigured*
      — it must NOT just say "down"
- [ ] `192.168.0.151` is still reported healthy
- [ ] Evidence names all three depths and which one failed first

Restore:

```bash
sudo networksetup -setdnsservers Wi-Fi 192.168.0.151
sudo wg-quick up wg-local
```

Optional harder variant, same tunnel-down precondition — point at something that
answers ICMP but has nothing on port 53 (your gateway, `192.168.0.1`, if it is
not a resolver). The verdict should be **port filtered**, explicitly *not* "host
down". That distinction is the difference between "check your firewall" and
"check your routing", and getting it wrong sends you to the wrong place.

### 7. The resolver is judged by its answers

```bash
./dist/ws | grep -A3 'resolution'
```

- [ ] `10.0.10.13` is asked about **`lunacycle.net`** (the zone it serves), not a
      generic name it merely forwards
- [ ] The query type is `SOA`
- [ ] Evidence shows L3, L4 and L7 separately

### 8. Tunnel down — nothing is invented

```bash
sudo wg-quick down wg-local
./dist/ws
```

- [ ] Overlay findings disappear (no tunnel) — and nothing claims a tunnel is
      healthy
- [ ] The resolver set shrinks back to your own configured resolver
- [ ] No finding still refers to `10.0.10.13`

```bash
sudo wg-quick up wg-local
```

### 9. Offline — it completes, it does not hang

Turn Wi-Fi off, then:

```bash
time ./dist/ws
```

- [ ] Completes well inside the 30s run budget
- [ ] Does not hang, does not crash, produces a report
- [ ] Failures are reported as failures, not as silence

Turn Wi-Fi back on.

### 10. No dependency on celilo

```bash
grep -rn "from '@celilo/" src/ --include='*.ts'   # expect: no output
bun test src/gates.test.ts
```

- [ ] No runtime import; the gate test passes

(A plain `grep '@celilo/'` also matches the prose in `findings.ts` explaining why
the shape is copied rather than imported. Match on `from '` to avoid that.)

---

## What I want back

For anything that looks wrong, the useful report is:

1. what you ran
2. what it printed (the finding, including its `key` line)
3. what you expected instead

The most valuable findings in this pass, in order:

1. **A rung reporting health it did not verify** — the failure mode the whole
   design exists to prevent
2. **A remediation that would do damage if you ran it** — one of these was found
   during the migration and fixed
3. **A cause misattributed** — right that something is wrong, wrong about why
4. Wording that is confusing or that buries the thing you should look at first
