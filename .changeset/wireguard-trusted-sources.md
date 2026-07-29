---
'@celilo/capabilities': minor
'@celilo/cli': minor
---

Add trusted-source registration to the firewall capability, and compose
`trustedSubnets` instead of deriving it from a single origin.

A firewall provider may now implement an optional
`registerTrustedSource` / `withdrawTrustedSource` / `listTrustedSources` trio,
letting a module declare "my subnet reaches the managed zones" — a thing no port
forward can express. `iptables` implements it; `greenwave` deliberately does not,
and its absence is detectable (`supportsTrustedSources`) and loud
(`requireTrustedSources` throws, naming the provider and the subnet). A silent
no-op is prohibited by the contract: a discarded registration yields
infrastructure that believes it has reach it does not have.

celilo-side, registrations land in a new `trusted_sources` registry (migration
`0016`) and are merged with the derived control-plane subnet and a new
`firewall.trusted_subnets` operator override. With nothing registered and no
override, the rendered ruleset is byte-identical to before.

**Publishing note (ISS-0104).** This is a `@celilo/capabilities` API change, and a
module runs the capability code it BUNDLES, not the one the management install
has. So every consuming module must be republished against the new version, and
each `modules/*/scripts/package.json` pin bumped to match — `iptables` most of
all, since it is the provider that implements the new methods. The publish
preflight's bundled-dep gate will flag a mismatch; do not wave it through with
`--allow-stale`.

Also adds the `network.vpn.subnet` system-config key — which technitium has
derived from since #275 but which was not settable — and a `trusted_sources`
audit category reporting reach granted on a firewall to a network celilo does
not recognise, rather than removing it silently at the next converge.
