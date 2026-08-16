---
'@celilo/cli': minor
---

Load `control_plane_vpn` from its provider module.

Adds the `CAPABILITY_MODULE_MAP` entry pointing at
`scripts/control-plane-vpn-functions.ts`. Without it the loader skips the
capability entirely and a consumer is told the provider "does not provide" a
capability it demonstrably does — the failure mode that gate
(`capability-map-coverage.test.ts`) exists to catch.

The `wireguard` module change that ships alongside is a registry release, not an
npm one, and carries its own `manifest.yml#version` bump.
