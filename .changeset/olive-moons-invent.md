---
---

forgejo modules: register runners at any Forgejo scope (celilo#627)

No workspace package changes — this ships module code only. `forgejo-runner`
and `forgejo-builder` both bump `manifest.yml#version` (0.1.0 → 0.2.0), and
`forgejo` bumps to 0.3.5; modules release through the celilo registry, not npm.
