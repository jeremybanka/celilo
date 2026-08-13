---
'@celilo/cli': minor
'@celilo/mcp': patch
---

`module remove` now stops and marks the module ERROR when its `on_uninstall` hook fails, instead of asking whether to continue.

`on_uninstall` is what withdraws a module's cross-module state — port forwards, DNS records, web routes. If it fails, that state may still exist and there is no record of how much the hook managed before dying. Previously this asked "Continue removing the module anyway?" in a terminal and **silently continued** when not attached to one, so every scripted removal orphaned that state by default, and the module was deleted with no trace beyond a `module_operations` row.

The module is now left in place, marked `ERROR` with the reason, so `module list` and `system doctor` show it. The way forward is deliberate: inspect what the hook left behind, clean it up, then re-run with `--force`, which now means "I have remediated this by hand; delete the record anyway" rather than "try again".

**Breaking for automation that relied on the old silent-continue.** A script removing a module whose teardown fails will now fail rather than proceeding; add `--force` where orphaning is genuinely intended.
