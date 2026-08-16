---
'@celilo/capabilities': minor
---

Add the `private_web` capability contract — HTTP ingress served to the fleet and
not to the public internet, with an internally-issued certificate whose CA a
consumer can obtain and bundle.

A sibling of `public_web` rather than a flag on it: `public_web` treats an
unreachable route as a deploy failure and publishes a public record to prevent
one, so a `private: true` option would invert its central invariant. The request
types are `public_web`'s own, so a consumer can write
`private_web ?? public_web` and call through the union without branching.

Contract only. The `caddy-internal` provider follows separately — a module
resolves `@celilo/capabilities` from its own bundled copy (celilo#173), so a
provider cannot typecheck against a capability that is not on the registry yet.
