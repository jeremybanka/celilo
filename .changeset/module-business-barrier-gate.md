---
'@celilo/cli': patch
---

Add the module-business barrier recurrence gate (celilo#846 Phase 1).

Four scans in `src/policy/no-module-business-in-core.test.ts` against a checked-in
baseline seeded with the audit's open rows: tables must declare an `@owner`, core
must not name new capabilities, service filenames must not carry a capability
name, and provider-implementation literals must not spread. Every table in
`db/schema.ts` now carries an `@owner` tag. No behavior change.
