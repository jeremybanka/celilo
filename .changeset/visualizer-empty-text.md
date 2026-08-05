---
"@celilo/visualizer": patch
---

Treat an explicit empty `text` as "no wordmark" instead of falling back to
`celilo`. `renderCeliloMark` used `opts.text || 'celilo'`, so a caller asking
for a bare curtain — a narrow decorative strip, say — silently got `celilo`
stamped across it.
