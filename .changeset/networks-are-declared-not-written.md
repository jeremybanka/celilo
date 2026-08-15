---
'@celilo/cli': minor
---

celilo owns the network namespace: a module requires a network, it never defines one

A module manifest can now declare `requires.networks: [{ name: <network> }]`. The
requirement names the network and carries no value — a `subnet:` on the requirement is
rejected by the schema, with a message saying why.

When a required network has no `network.<name>.subnet` in system config, the deploy asks
for one in its interview phase, before generation and before any hook runs. The question
goes over the generic bus interview, so it is answerable by whatever responder is
attached and behaves the same headless as interactive. A well-known name is offered a
suggested range from `schemas/system_config.json`'s new `suggested` field — an offer in a
question, never a seeded row: `system init` still seeds no network addressing.

Also fixes a `$system:` derivation that could never resolve a key containing a hyphen.
`derive_from: "$system:network.control-plane-vpn.subnet"` looked up `network.control` and
threw, silently swallowed for optional variables — so technitium's `vpn_subnet` and
`secure_mgmt_subnet` had never resolved.
