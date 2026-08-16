---
---

fix(wireguard): import-on-adopt, so the last peer can be revoked (celilo#765)

No workspace package changes. The `wireguard` module ships through the celilo
registry, so this is a `manifest.yml#version` bump (0.4.0 → 0.5.0) rather than a
package release. The one celilo-side edit is to an integration test.
