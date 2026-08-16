---
---

fix(celilo-apt-repo): `apt_publish` accepts a `.deb` from any module (celilo#434).

No workspace package release — this is a module change, carried by the
`manifest.yml` bump from 1.0.0 to 1.0.1. The server file is shipped by the
Ansible role, so the fix reaches the fleet on redeploy.
