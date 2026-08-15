---
'@celilo/cli': patch
---

Hooks and capability factories now see derived config values that were never
written to `module_configs`.

`loadHookConfigMap` read that table and nothing else, so a derived variable with
no stored row was invisible to every hook and every capability factory. On
2026-08-14 that was `technitium.vpn_subnet`: split-horizon DNS got no view for
the admin VPN, queries from it returned NOERROR with zero records and fell
through to public DNS, and the forge became unreachable while every service
reported healthy. The map is now completed from the resolution context, which
recomputes derived values from their current upstream.

`buildResolutionContext` is split in two so that read is safe to do: it keeps
its provisioning side effects (seeding config rows, allocating addresses,
recording the deployed system), and a new `readResolutionContext` computes the
same values without writing anything.

Also fixes the substitution that made `vpn_subnet` unresolvable in the first
place: `$system:` keys may contain hyphens, so `$system:network.control-plane-vpn.subnet`
and `$system:network.secure-mgmt.subnet` now resolve instead of stopping at the
first hyphen, failing, and — being optional — vanishing without a word.
