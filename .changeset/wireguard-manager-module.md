---
'@celilo/cli': patch
---

`CELILO_CORE_MODULES.md` documents the new `wireguard-manager` module — the
`control_plane_vpn` consumer that turns enrolling an administrator's device from
an operator editing `peers` by hand into a web page, with the private key
generated in the browser and never leaving it.

Documentation only in this package; the module itself ships through the celilo
registry under its own `manifest.yml#version`.
