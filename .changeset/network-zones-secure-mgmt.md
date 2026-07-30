---
'@celilo/cli': patch
---

fix(zones): `secure-mgmt` is a real zone everywhere, and stops being re-listed by hand

`NETWORK_ZONES` has six entries, but several hand-maintained copies of that list
had only five — the exact failure its own comment warns about ("a hand-maintained
runtime copy of this list silently dropped `secure-mgmt`").

Two were user-visible:

- `module show-zone` keyed its descriptions off a plain `Record<string, string>`
  that covered neither `internal` nor `secure-mgmt`, so both rendered as
  **"Unknown zone"** — reproduced on the live fleet. The map is now keyed by
  `NetworkZone`, making a future zone a compile error instead.
- The exported `schemas/module-manifest.schema.json` — what validates every
  `modules/*/manifest.yml` in the editor and what the MCP dev server serves module
  authors — enumerated five zones, so a manifest declaring `secure-mgmt` was
  flagged as invalid even though zod accepted it.

The rest removes the duplication rather than adding a sixth copy:

- `capabilities/well-known.ts` declared its own independent `NetworkZone` union;
  it now re-exports the derived one.
- `ipAllocations.zone` / `ipReservations.zone` shared a hand-written union, and
  `machine-pool.ts` cast to a *stale* copy of it that was missing `secure-mgmt`
  (its comment claimed the only difference from `NetworkZone` was `external`).
  All three now use a derived `AllocatableZone = Exclude<NetworkZone, 'external'>`.
- The manifest zod enum is `z.enum(NETWORK_ZONES)` rather than a literal list.

Also fixes a pre-existing `bun run check:schema` failure: the checked-in JSON
Schema had been hand-edited with a `pattern` and descriptions for
`health_check.interval` that the generator could not reproduce, because that
validation lives in a `.superRefine()` and only `.regex()` survives the export.
The zod schema now carries both, so the generated file keeps the richer contract
and the sync gate passes.

Docs corrected to six zones: `CLAUDE.md`, `GLOSSARY.md`, `openspec/specs/network-zones`
(the normative "SHALL be exactly one of"), `security-model`, `module-systems-addressing`,
`well-known-capabilities`, `MODULE_DEVELOPMENT_GUIDE`, and both `VISION.md`s.
Enumerations that deliberately name only the firewall-segmented subset
(`dmz`/`app`/`secure`) were left alone.
