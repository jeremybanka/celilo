---
'@celilo/cli': patch
---

`machines_reachable` findings are keyed by hostname, so suppression can match
them (celilo#596).

The check subjected its findings on the machine's database UUID, producing
`builtin:machines_reachable/machine:<uuid>`, while the suppression engine
resolves a machine's ancestor key from its hostname
(`builtin:machines_reachable/machine:<hostname>`). The two could never match, so
an unreachable machine suppressed nothing and every module deployed on it paged
independently — the exact cascade suppression exists to prevent.

The UUID field is deleted from `MachineReachableResult` rather than left unused:
its only reader was the defect. `disk-space.ts` already keyed on hostname and
cites this issue as the reason.
