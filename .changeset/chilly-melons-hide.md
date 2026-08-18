---
"@celilo/cli": patch
---

`celilo module secret get` is now documented in `celilo module --help` and
offered by tab completion. The command already existed and worked; it was simply
undiscoverable, which is why a module shipped asking an operator to invent a
password that celilo could have generated and handed back.
