---
---

Correct decision D1's justification in the `module-pause-lifecycle` design: widening a
TypeScript union does not make the type-checker enumerate affected sites, and `check:typecheck`
proved it by surfacing zero. The decision stands for a different and better reason — celilo's
19 state checks are allow-lists, which makes `PAUSED` fail-safe. Planning-doc correction only,
no package release.
