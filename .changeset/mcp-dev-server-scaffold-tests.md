---
---

feat(mcp-dev-server): scaffold_module generates tests (testable hooks + unit test + cele2e stub)

After the first real run (tango-nexus) shipped a module with no tests, the
scaffolder now emits hooks in the testable injectable-deps shape, a `bun test`
unit test alongside each hook (no harness needed), and a skipped cele2e e2e stub
in `tests/`. Instructions/tool descriptions make "you have a passing test" part of
the workflow. Empty changeset: `@celilo/mcp-dev-server` is `private`, no npm release.
