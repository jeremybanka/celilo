---
'@celilo/e2e': minor
---

Move the simulated network off the real fleet's address space (#539).

Every simulated PRIVATE zone now lives inside `SIM_PRIVATE_SUPERNET`
(`10.226.0.0/16`), declared once in `src/types.ts` and derived from there by the
compose generator, the zone classifier and the harness's `system init`:

| zone | was | now |
|---|---|---|
| internal | 192.168.0.0/24 | 10.226.1.0/24 |
| dmz | 10.0.10.0/24 | 10.226.10.0/24 |
| app | 10.0.20.0/24 | 10.226.20.0/24 |
| secure | 10.0.30.0/24 | 10.226.30.0/24 |
| secure-mgmt | 10.0.120.0/24 | 10.226.120.0/24 |

Host octets are unchanged, so `caddy` is still `…10.10`. The public side
(`isp-external`, `internet-external`) is untouched.

**Breaking for consumers**: any test that places a machine at a literal old
address (`.dmz({ caddy: '10.0.10.10' })`) must be renumbered — prefer
`zoneIp('dmz', 10)`, newly exported alongside `SIM_PRIVATE_SUPERNET`.

Why: the sim's zones used to be byte-identical to a production celilo fleet's,
so a leaked stack on celilo's own forgejo-builder (which lives in the real dmz)
claimed the builder's own /24 and blackholed every containerized CI job's route
to the forge. Teardown cannot prevent that — a SIGKILL runs no handler — so the
addresses moved instead. The better reason: nothing may be magic about the octets
production happens to use.

Also fixes a real bug the renumber exposed: fw-main's "don't NAT between
segmented zones" rule was written as `-s 10.0.0.0/8 -d 10.0.0.0/8`, which only
meant "protected↔protected" because `internal` happened to be numbered out of
192.168/16. It now takes the zone list explicitly (`PROTECTED_SUBNETS`).

`src/address-plan.test.ts` is the recurrence gate.
