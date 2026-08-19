---
'@celilo/capabilities': minor
---

`applyRenderedConfig` accepts an optional `statePath` for its transactional
backup and durable last-render record.

This lets callers keep `.celilo-bak` and `.celilo-prev` outside daemon include
directories that parse every neighboring file, while the managed configuration
remains at its canonical path. When a caller opts in, legacy artifacts beside
the managed file are migrated or removed before validation.
