## Why

Adding a VPN peer today means an operator editing `peers` in the `wireguard`
module's config and redeploying. That is correct and it does not scale to people:
every device any administrator owns costs an operator's attention, and the person
who wants the tunnel cannot get one without asking.

The `wireguard` module was built anticipating this. Its D6 says peers are records
rather than config prose "so peers can later be added by something other than an
operator editing module config", key handling stays server-side "so a future
distribution UI does not have to undo a leak", and client addressing comes from a
declared subnet "so per-user assignment later is an allocation policy rather than
a schema change" (`openspec/changes/wireguard-module/design.md` D6). This change
is that later.

The hard part is not the web app. It is that a self-service UI lives in the DATA
plane and peer registration is a CONTROL-plane act, and celilo's two planes do not
have a door between them. Getting that boundary right is most of this proposal.

## What Changes

- **A new `wireguard-manager` module**: a web app in the `app` zone with its own
  database of devices, behind an identity provider (`idp`), served by a web
  provider that creates no public ingress.
- **A new `control_plane_vpn` capability**, PROVIDED by `wireguard` and REQUIRED by
  `wireguard-manager`. `registerClient` / `revokeClient` / `listClients`, plus the
  facts a client config needs (endpoint, server public key, client address pool).
  This is the first capability `wireguard` provides; today its
  `provides.capabilities` is `[]`.
- **The provider stores its own registrations, in its own module config**, under a
  key separate from the operator's declared `peers`. celilo grows **no new table
  and no migration** — `module_configs` already carries arrays in `valueJson`
  (`apps/celilo/src/db/schema.ts:125`) and is already backed up and restored per
  module. The tunnel's rendered peer set becomes a union of the two keys, read live.
- **A new `reconcile_clients` lifecycle hook**, declared by `wireguard-manager` and
  driven by a `timer.tick.*` subscription. It reads the app's device list over the
  app's own API and calls the capability. `refresh_registrations` on
  `timer.tick.15m` (`modules/namecheap/manifest.yml:103`) is the precedent for a
  periodic hook that re-asserts a ledger.
- **The app allocates client addresses from a pool the provider reserves.** A
  `client_pool` CIDR carves the manager's range out of the client subnet, the way a
  router separates statics from its DHCP pool, so the two allocators cannot
  collide and the config can be downloaded the moment it is created.
- **A new `private_web` capability**, provided by a second caddy deployment that
  publishes no public DNS record and opens no inbound path, using `tls internal`
  with the CA certificate shipped in the same bundle as the tunnel config.

## Impact

- **Affected specs:** new `control-plane-vpn` (the capability) and
  `vpn-self-service` (the manager's behaviour). `wireguard-vpn` (the peer set
  becomes a union with a live-read projection). New `private-web`.
- **Affected code:** `packages/capabilities/` (new `control-plane-vpn.ts`, registry
  entry, new hook name), `apps/celilo/src/hooks/capability-loader.ts`
  (`CAPABILITY_MODULE_MAP`), `apps/celilo/src/hooks/types.ts` and
  `apps/celilo/src/manifest/{schema.ts,contracts/v1.ts}` (the hook name is a closed
  list in four places), `modules/wireguard/` (capability functions, union render,
  pool validation), `modules/caddy/` or a sibling (private ingress),
  `modules/wireguard-manager/` (new).
- **No celilo schema change.** No new table, no migration.
- **Fleet cost:** a `@celilo/capabilities` change forces republishing every
  consuming module, because modules run their bundled copy (celilo#173). The
  `wireguard-module` change paid this once for `registerTrustedSource`
  (`design.md` D4) and the same argument applies: land the capability and both
  modules in one cycle.

## Blocked on

**celilo#765 — `wireguard` cannot revoke its last peer.**
`buildApplyTunnelCommand` branches on `peers.length > 0`
(`modules/wireguard/scripts/wireguard-config.ts:213`) and the manifest sets
`default: []`, so "I said nothing about peers" and "I want zero peers" are the same
value. Until that is fixed by import-on-adopt, the BOX is the source of truth for
the peer set, the last peer cannot be revoked, and a hand-added peer is preserved
forever and never reported. A manager module cannot be authoritative over a peer
set the host still owns. This proposal assumes #765 has landed.

## Scope note: everyone enrolled here is an administrator

The control-plane VPN's client subnet is a registered trusted source, permitted to
initiate into every managed zone (`apps/celilo/src/services/trusted-sources.ts`).
There is no second subnet with narrower rights, and per-peer narrowing is not
available — WireGuard's `AllowedIPs` is crypto-key routing, not access control.

"Self-service" therefore means self-service **for administrators**. The identity
group gating the UI must be an administrator group, and the README must say that
enrolling a device grants fleet-wide reach. Left unstated, a friendly web form is
exactly the thing that makes handing out fleet access feel routine.

## Design decisions

All open questions from the first draft were resolved in review and now live as
decisions in `design.md`: two hops and no cross-module URL (D1), the provider
storing its own registrations (D2), the closed-world union render (D3), the address
pool (D4), immediate download with provisioning as a separate axis (D5), the two
revocation guards (D6), pause behaviour (D7), the capability's name (D8),
administrator-only enrolment (D9), private ingress (D10), internal-only enrolment
(D11), and revocation latency (D12).
