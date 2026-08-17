---
'@celilo/capabilities': major
'@celilo/cli': major
---

Providers clean up after a removed consumer (celilo#847, celilo#855)

A capability is two-sided. The consumer asks, the provider mints something in
its own world — a site block in caddy's Caddyfile, a DNAT rule in a ruleset, an
OIDC client at authentik, a registered CI runner at forgejo — and `module
remove` only ever touched one side of it. The FK cascade made that worse rather
than better: celilo's row disappeared, so the provider's next converge had no
way to learn the thing had ever existed. The registry went quiet and the machine
kept serving.

Removal now dispatches a new `on_consumer_removed` hook to every provider of
every capability the departing module declared, once per provider, and each
withdraws what it minted. This replaces `services/web-route-cleanup.ts`, which
did the same job for exactly one capability, called by name from core.

A failed withdrawal never blocks the removal — the consumer goes and the failing
PROVIDER is marked ERROR, naming the departing consumer. The hook is a full
converge, so after a failure the provider's state is unknown rather than "one
thing missed", and dispatch continues to every other provider.

MAJOR, because withdrawal comes off the consumer-facing capability surface:

- `FirewallCapability` loses `unexposeService` and `withdrawTrustedSource`
- `PublicWebCapability` loses `unregister_routes`
- `PrivateWebCapability` loses `unregisterRoutes`
- `RegisterTrustedSourceRequest.subnet` becomes `subnets: string[]`
- `IssueRunnerTokenRequest` gains a required `runnerName`
- `PortForwardStore.add`/`remove` become `replace`; `TrustedSourceStore` likewise
- `PortForward` gains `registeredBy`

Withdrawal is the provider's job now, and that is stated as a type rather than
as prose. A consumer gives state back by narrowing its own declaration:
`exposeService` and `registerTrustedSource` state a consumer's COMPLETE set, so
a port or subnet left out of a later call is withdrawn (celilo#855 — a module
that exposed `:8080` and redeployed exposing `:9090` used to keep both, and
nothing ever removed the first).

`port_forwards` gains `registered_by`, IN the unique index rather than beside
it: two consumers wanting the same forward are two rows, so one leaving cannot
delete a rule the other still needs. Migration 0025 is additive — existing rows
keep serving as unattributed and are adopted when their owner next re-declares
the same target.
