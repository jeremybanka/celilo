---
---

CI: let a version-packages PR pass `check-modules.sh` (celilo#642), and make
`modules/forgejo` compile against both @celilo/capabilities 0.10.0 and 0.11.0.

No workspace package ships. `modules/forgejo` bumps `manifest.yml#version`
(0.3.3 → 0.3.4); modules release through the celilo registry, not npm.
