---
---

ci: biome no longer formats generator output. `apps/celilo/drizzle/` (drizzle-kit) and `.claude/` (the Claude Code harness) join `**/package.json` as tracked generator output, and the build artifacts declared in nested `.gitignore` files — invisible to biome 1.x, which reads only the root one — are excluded too. `packages/e2e/tests/biome-ignores-generated-output.test.ts` derives that second list from the `.gitignore` files themselves so it cannot silently shrink. No package releases.
