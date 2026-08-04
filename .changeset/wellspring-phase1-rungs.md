---
'@celilo/wellspring': minor
---

Add `wellspring` (binary `ws`) — a standalone macOS network diagnostic that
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
