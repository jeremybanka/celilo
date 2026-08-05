---
'@celilo/wellspring': patch
---

§5 — the grace window is fed by the tick, and the files it writes cannot tear.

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
reader holding the file open still reads the old contents *whole*, and the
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
