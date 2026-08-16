---
---

wireguard-manager: the self-service app.

No package release. The app is a module artifact that ships inside the module
(celilo registry), not to npm, and the module's `manifest.yml` version bump
lands with the module itself. The root `package.json` change is a test-script
fix and the root package is not published.
