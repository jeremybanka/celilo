---
'@celilo/cli': patch
---

Recording a module operation's outcome can no longer destroy the error it was
called to record (celilo#737).

`failOperation` and `completeOperation` wrote to `module_operations` with no
guard. On celilo-mgr a `SQLITE_BUSY` inside `failOperation` propagated out of the
catch block that called it and REPLACED the deploy's own error, so the operator
was shown a database-locking problem and never learned what the deploy actually
did wrong — that error was destroyed and is unrecoverable. It also skipped the
`emitDeployFailed` that follows the call, so the event bus never learned the
deploy had failed, and the module was left `INSTALLED` while in fact verified.

Both writers now record through one guarded helper that logs a persistence
failure as a secondary warning and returns. `startOperation` deliberately still
throws: its row IS the in-flight lock `checkInFlight` reads to refuse a backup
during a deploy, so a silently-missing row would let the two run together.
