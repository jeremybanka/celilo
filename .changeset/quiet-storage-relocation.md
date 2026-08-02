---
'@celilo/cli': patch
'@celilo/core': patch
---

Add `celilo storage set-path <storage-id> <new-path>` to relocate a local backup
destination.

The command inspects the current archive directory and moves its contents to the
new location. If that directory is missing or unreadable — the celilo-mgr case in
#566, where a macOS path came across in a database restored onto a Linux host —
it says so and completes the path change rather than failing or pretending files
were moved. `--no-migrate` changes the path without touching archives.

Relocating always re-verifies against the new path. Underneath, any credential
change now clears the destination's verification stamp, so a `✓ Verified` can no
longer describe a destination it was never measured against.
