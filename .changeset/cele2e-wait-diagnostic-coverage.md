---
---

Test-only: carry the `cele2e-wait` failure diagnostic to every assertion that
reads the helper's verdict, not just the exit-code assertion.

The exit code is ambiguous in those tests — the helper's timeout path also exits
1 — so on main (run 1520) the instrumented assertion passed and the one below it
failed with no context. No published package changes.
