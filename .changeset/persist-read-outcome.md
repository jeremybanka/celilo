---
"@celilo/cli": patch
---

Record what every inbound read attempt produced, including the failures.

The only per-transport state celilo persisted was the receive cursor, and a
failed read produces no cursor — so `writeCursor` returned early and nothing was
written. The store could not represent a failure at all, which is why "this
transport has not been readable for a week" and "nobody replied for a week" left
identical traces.

Every attempt is now recorded with its outcome, and the last SUCCESS is carried
forward across failures, so a read failure reports how long it has been since
one worked: `signal COULD NOT BE READ: … (last read OK 3h ago)`.
