---
"@celilo/cli": patch
---

Remove the dead derived-value persistence block in `templates/generator.ts`.

`buildResolutionContext` runs first (`generator.ts:848`) and already writes
derived variables at `variables/context.ts:683`, so the insert-only block that
followed could never fire — its `if (!existing)` guard was always false. It read
as a second, competing persistence policy while being unreachable, which is the
kind of code that misleads the next reader into thinking there are two writers to
reason about. The single write now lives only in `context.ts`.

No behavior change. See `openspec/changes/derived-value-recomputation` for the
plan to remove that remaining write too.
