---
'@celilo/cli': patch
---

Fix `bun test` from the repo root, which was failing 668 tests for one missing path candidate.

`src/test-utils/setup-test-db.ts` carried its own copy of `findMigrationsFolder()`, and the copy had drifted from the exported one in `db/client.ts`: it listed only CWD-relative candidates and was missing the `join(currentDir, '../../drizzle')` fallback that resolves relative to the source file.

Run from `apps/celilo` the first candidate (`./drizzle`) hit and everything passed. Run from the **repo root** — which is where CLAUDE.md says to run the gate — every candidate missed, `setupTestDatabase` threw, `db` was never assigned, and each affected suite then failed a second time in its own `afterEach` on `db.$client`. One missing path candidate presented as hundreds of unrelated-looking assertion failures across the alerting, backup and deploy suites.

The duplicate is deleted and the shared helper imported instead.
