---
'@celilo/cli': patch
'@celilo/event-bus': patch
---

Bound the memory a backup upload needs, so large modules can be backed up at all

The S3 storage provider read the whole encrypted artifact into one Buffer before
handing it to PutObject. That was fine when this provider only carried system
envelopes of a few MB, and it stopped being fine when module backups started
using it: forgejo's envelope reached 1.87 GB, and on a 3784 MB management server
the OOM killer took it every hour for a day while the `on_backup` hook itself
reported success. Uploads now go through multipart, so peak resident bytes is
16 MB per part times a queue depth of 4 — 64 MB measured, constant, whatever the
artifact weighs.

Three things that let that run for a day unnoticed are fixed with it:

- A handler killed by a signal was reported as `handler exited with code 137`.
  It now says it was killed by SIGKILL and that the OOM killer is the usual
  sender, which is the difference between a day of diagnosis and a minute of it.
- Due-ness was measured only from the last SUCCESSFUL backup, so a module that
  could not succeed was due at every hourly tick forever — a *daily* module was
  retried 24 times a day. After three consecutive failures the interval is now
  measured from the last attempt instead. Staleness alerting is unaffected: it
  still measures from the last success, so backing off does not go quiet.
- `celilo backup list` showed a tidy column of `✗ 0 B` rows that reads as a
  working hourly cadence. It now states, per module, when that module's data was
  last actually captured, and how many attempts have failed since.
