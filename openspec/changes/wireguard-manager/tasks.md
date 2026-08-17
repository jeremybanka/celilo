# Tasks

Design decisions D1–D12 in `design.md` are settled. This list implements them.

## Phase 1 — prerequisite (NOT this change)

- [ ] 1.1 celilo#765 lands: import-on-adopt, so "no peers declared" and "zero
      peers" are distinct and the box stops being the source of truth. Nothing
      below is safe until it has — D3's closed-world render depends on it.

## Phase 2 — the `control_plane_vpn` capability

- [ ] 2.1 `packages/capabilities/src/control-plane-vpn.ts` — request/result types
      and `ControlPlaneVpnCapability`. Public key and address in; no private key
      anywhere. Read-only members expose the endpoint, the server public key and
      `clientPool`.
- [ ] 2.2 Register it: `CapabilityRegistry`, `KNOWN_CAPABILITY_NAMES`, and the
      `_CompleteCoverage` assertion in `capability-registry.ts`; export from
      `index.ts`.
- [ ] 2.3 `CAPABILITY_MODULE_MAP` entry in `capability-loader.ts`.
- [ ] 2.4 No DB work. No table, no migration — registrations live in the provider's
      module config (D2). If this phase grows a schema change, the design has been
      departed from; stop and raise it.

## Phase 3 — `wireguard` provides it

- [ ] 3.1 `modules/wireguard/scripts/control-plane-vpn-functions.ts` via
      `defineCapabilityFunction`. Server public key read live off the host
      (`wg pubkey`), never stored.
- [ ] 3.2 `registered_peers` as a module config key, written through
      `upsertModuleConfig`, kept separate from the operator's `peers` (D2). Assert
      in a unit test that `revokeClient` cannot remove an entry from `peers`.
- [ ] 3.3 `client_pool` config variable + `validate_config` refusing any declared
      peer inside it, naming the peer and the pool (D4). This check must exist
      before the first deploy, not after — it is the whole mitigation for a bad
      split.
- [ ] 3.4 `registerClient` validation: in-pool, not already registered,
      well-formed. Throws on each, with the address and pool named.
- [ ] 3.5 Union render (D3): `peers` ∪ `registered_peers`, both read live. Pure
      function, unit-tested against an explicit table of (declared, registered,
      on-box) combinations — including all-empty, which must render zero peers and
      not preserve the box's.
- [ ] 3.6 Drift reporting for an on-box peer in neither source.
- [ ] 3.7 `provides.capabilities` in the manifest (currently `[]`), version 1.0.0;
      bump `manifest.yml#version` (minor — new capability surface).

## Phase 4 — the `reconcile_clients` hook

- [ ] 4.1 Add the hook name in all four closed lists:
      `packages/capabilities/src/types.ts`, `apps/celilo/src/hooks/types.ts`,
      `apps/celilo/src/manifest/contracts/v1.ts`,
      `apps/celilo/src/manifest/schema.ts`.
- [ ] 4.2 `ClientReadResult` as a discriminated union (D6 guard 1). Assert in a
      unit test that an unreadable result cannot reach the diff.
- [ ] 4.3 Pure diff: (app devices + tombstones) × (registered clients) → a plan of
      registrations and revocations. Tombstone-driven revocation only (D6 guard 2).
      Table-driven tests; the truncated-list and restored-old-backup cases must both
      plan zero revocations.
- [ ] 4.4 Injectable HTTP seam for reading the app, following
      `modules/namecheap/scripts/ddns-core.ts`.
- [ ] 4.5 Write-back of provisioning state, per device, continuing past a single
      failure and naming it (D5).

## Phase 5 — `private_web`

- [ ] 5.1 `packages/capabilities/src/private-web.ts` — `publishStaticSite` /
      `registerReverseProxy` shaped as a subset of `public_web`'s, so a consumer
      can target either. No `dns_registrar` path.
- [ ] 5.2 Provider: a caddy deployment that never calls `exposeService`, registers
      internal DNS via `dns_internal`, and uses `tls internal`.
- [ ] 5.3 Expose the internal CA certificate so the manager can bundle it (D10).
- [ ] 5.4 Spec delta for `private-web`.

## Phase 6 — the `wireguard-manager` module

- [ ] 6.1 Manifest: `requires` `control_plane_vpn`, `idp`, `private_web`;
      `requires.system.zone: app`. No `firewall` — ingress belongs to the web
      provider, and by D11 there is none to open.
- [ ] 6.2 `on_install`: mint a stable automation token via `idp.create_token`
      (idempotent on identifier — the documented use case), register the reverse
      proxy route, write endpoint + server public key + `clientPool` into the app's
      config.
- [ ] 6.3 Administrator-group gating on the idp application (D9). A test asserting
      a non-member cannot add a device.
- [ ] 6.4 The app: browser-side keypair generation, allocation from the pool,
      immediate config download, per-person scoping, the PENDING → PROVISIONED →
      REVOKED state machine with a FAILED branch (D5), tombstones on delete.
- [ ] 6.5 `health_check`, `on_backup` (its device list is real state),
      `on_uninstall`.
- [ ] 6.6 `subscriptions:` entry driving `reconcile_clients` at the D12 cadence,
      `max_attempts: 1` — the next tick is the retry, as `namecheap` does.

## Phase 7 — proving it

- [x] 7.1 e2e: register through the capability, deploy, assert the peer is in the
      rendered config on the box.
- [x] 7.2 e2e: revoke the LAST client and assert it leaves the box. This is the
      case celilo#765 makes impossible today and the one most likely to regress.
- [x] 7.3 e2e: a reconcile against an unreachable app fails and revokes nothing —
      assert the registered set is unchanged, not merely that the hook errored.
      Rule 7.6: prove the gate fails.
- [x] 7.4 e2e: pause the manager, assert the tunnel still serves its clients.
- [x] 7.5 e2e: assert the manager's hostname resolves to nothing publicly and has
      no inbound exposure (D11). The simulator's public-boundary rules make this
      checkable from the outside vantage.
- [x] 7.6 Fixture setup follows the house rules — every required config value and
      secret set up front, machines earmarked, stages declared.

## Phase 8 — done means documented

- [ ] 8.1 `apps/celilo/CELILO_SUBSYSTEMS.md`: `control_plane_vpn` and `private_web`
      in the known-capability table. Note explicitly that `control_plane_vpn` keeps
      its state in the provider's module config rather than a celilo table, so the
      next reader does not go looking for one.
- [ ] 8.2 `apps/celilo/CELILO_CORE_MODULES.md`: `wireguard-manager` added;
      `wireguard`'s `provides` updated; the private-ingress caddy described.
- [x] 8.3 `GLOSSARY.md`: `private_web` vs `public_web` vs `external_web`.
- [ ] 8.4 README states: enrolment grants administrator reach (D9), enrolment is
      `internal`-only (D11), the revocation window and
      `celilo module run-hook wireguard-manager reconcile_clients` (D12).
- [ ] 8.5 A changeset for the workspace packages; a `manifest.yml#version` bump for
      each module. Separate concerns, both required.
