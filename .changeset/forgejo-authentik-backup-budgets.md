---
---

Raise the `on_backup` / `on_restore` timeout budgets on `forgejo` (0.3.6) and the
`on_restore` budget on `authentik` (1.2.2). Both declared an outer timeout below
the sum of their own step timeouts, so a hook using its full allowance would be
killed mid-step and the run would end without recording an outcome. Module-only
change — no package release.
