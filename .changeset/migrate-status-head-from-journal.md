---
'@celilo/cli': patch
---

`system migrate --status` tests no longer pin the head migration by name.

They asserted on `0019_backup_pid` literally, so every migration added
afterwards broke two tests that have nothing to do with it. The head is now
read from the journal; the `backups.pid` assertion stays literal because that
missing COLUMN is the celilo#604 case a table count cannot see.
