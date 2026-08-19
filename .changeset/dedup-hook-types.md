---
'@celilo/capabilities': patch
---

`HookDefinition` drops the dead `inputs?: string[]` / `outputs?: string[]` fields.

Hook inputs and outputs moved to the contract registry
(`apps/celilo/src/manifest/contracts/v1.ts`, keyed by `celilo_contract`) and the
executor resolves the signature at runtime; this declaration kept the fields
afterwards. No manifest in the repo sets either, and the only fields read off a
`HookDefinition` are `script` and `timeout`.

Patch rather than major despite being a type removal: the fields are optional
and provably unread, so no consumer can be setting one — and removing them is
what let `apps/celilo/src/hooks/types.ts` stop declaring its own second copy of
`HookDefinition`, `HookLogger` and `HookContext`.
