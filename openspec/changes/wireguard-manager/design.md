## Context

`modules/wireguard` owns the admin tunnel on the firewall host. Peers are records
in module config, typed by an operator, rendered into `/etc/wireguard/<iface>.conf`
and applied with `wg syncconf`. That is a working control-plane story and it has no
user-facing half.

The wanted shape is ordinary: an administrator opens a web page, signs in, clicks
"add device", and gets a client config. What makes it non-ordinary in celilo is
where the two halves live.

```
   CONTROL PLANE                                DATA PLANE
   (celilo-mgr, secure-mgmt)                    (deployed systems)

   ┌────────────────────────────┐               ┌──────────────────────────┐
   │ celilo process             │               │ wireguard-manager (app)  │
   │  ├ capability-loader       │               │  ├ web UI                │
   │  │   import()s provider    │               │  ├ own SQLite DB         │
   │  │   scripts IN-PROCESS    │               │  └ its own HTTP API      │
   │  ├ hooks                   │               └──────────────────────────┘
   │  ├ celilo.db               │               ┌──────────────────────────┐
   │  └ event bus / dispatcher  │               │ firewall host            │
   └────────────────────────────┘               │  └ wg0 (the tunnel)      │
                                                └──────────────────────────┘
```

A capability is an in-process JavaScript object. `loadCapabilityFunctions`
(`apps/celilo/src/hooks/capability-loader.ts`) `import()`s the provider module's
script inside the celilo process on celilo-mgr and injects the resulting object
into a consuming module's hook context. A deployed web app in the `app` zone has
no capability-loader and no celilo process. **A user clicking a button in the data
plane cannot reach the control plane, and must not be handed a credential that
lets it** — granting the app a celilo Remote API principal was considered and
rejected: the app would then hold a key that can run celilo commands, and a web
app's compromise would become a fleet compromise.

So there is no direct path, and the design is two hops.

## Goals / Non-Goals

**Goals:**

- An administrator adds and removes their own devices without an operator editing
  YAML.
- Registered peers survive the manager being paused, removed, restored or broken.
- No module holds another module's URL. Cross-module reach is a capability or it
  does not exist.
- A failed read is never mistaken for an empty answer, and an empty answer is never
  a revocation instruction. Two independent guards, because this failure class has
  landed twice already.
- The private key never transits celilo, preserving the property
  `modules/wireguard/scripts/wireguard-config.ts` already holds.

**Non-Goals:**

- Fixing celilo#765. It is a prerequisite, not part of this change.
- **Non-administrative users.** This tunnel is the control-plane VPN and its client
  subnet is a registered trusted source, so every device enrolled through this UI
  gets reach into every managed zone. See D9 — everyone enrolled here is an
  administrator, and that is the decision, not an oversight.
- Replacing operator-declared peers. Module config stays a valid way to declare a
  peer; registration is additive.
- A general "device inventory" product. This registers WireGuard clients.

## Decisions

### D1: Two hops, and neither of them is a URL

```
   ①  CROSSING THE PLANES              ②  BETWEEN MODULES
   ─────────────────────               ────────────────────
   wireguard-manager (module)          wireguard-manager (module)
     reconcile_clients hook              → capabilities.control_plane_vpn
     on timer.tick.*                         .registerClient()
        │                                    .revokeClient()
        │ HTTP, bearer token                     │
        ▼                                        ▼
   wireguard-manager (app)             wireguard (module) provides it
     GET  /api/devices                    → validates and stores
     POST /api/devices/:id/state          → renders + pushes to the host
```

**Hop ① is a module talking to the service it deployed.** That is ordinary and
every module with a `health_check` already does it. The manager module configured
this app, knows its address from `module_systems`, and holds a token it minted for
itself. Nothing about it crosses a trust boundary that was not already crossed at
deploy time.

**Hop ② is a capability, never a URL.** This is the load-bearing half. A hardcoded
cross-module URL is invisible to celilo's dependency graph, and four separate
mechanisms read that graph: deploy ordering, pause cascade order
(`services/update/dep-graph.ts`), the provider-removal guard
(`apps/celilo/src/services/remove-guard.ts`), and the capability-ABI audit. A URL
would be missed by all four.

The concrete failure that argues loudest: `celilo module pause wireguard`
currently refuses if a consumer declares it, because `findRemovalBlockers` and the
cascade both read `requires`. With a URL instead, pausing `wireguard-manager`
would silently stop the reconcile while the render still happened — and under a
closed-world render an empty client list revokes everyone's access. The capability
declaration is what makes celilo aware there is a relationship to preserve.

### D2: The provider stores its own registrations, in its own module config

The manager calls `control_plane_vpn.registerClient(...)`. The `wireguard` module
receives that request, validates it, and stores it. Nothing else is needed, and in
particular **celilo does not grow a table for this.**

Registrations land in `module_configs` under a key of wireguard's own,
`registered_peers`, kept **separate from the operator's `peers`**:

```
   module_configs
     (wireguard, peers)             ← operator's declaration.  Machines never write here.
     (wireguard, registered_peers)  ← the capability's store.  Operators never edit this.
```

Everything this needs already exists: `module_configs` carries arrays and objects
in its `valueJson` column (`apps/celilo/src/db/schema.ts:125`),
`upsertModuleConfig` writes them (`apps/celilo/src/services/module-config.ts:88`),
and both keys are archived and restored per module
(`backup-create.ts:270`, `backup-restore.ts:147`). No new table, no migration, no
celilo-side machinery specific to one capability.

**Why two keys rather than one array.** A single `peers` list would mean a machine
rewriting a value an operator typed, and a revocation path that has to be trusted
not to delete the wrong entry. Two keys make that structural instead of careful:
`revokeClient` can only touch `registered_peers`, so it *cannot* remove a peer the
operator declared — the same safety `unregister_routes()` gets from its captured
`moduleId` (`packages/capabilities/src/public-web.ts:949`), but without needing a
`registered_by` column to enforce it.

**celilo's copy is a projection, not the truth.** The app is the source of truth
for who has a device. The reconcile is one-directional (app → provider), and under
D6 an absent entry is never a revocation, so the provider's copy can lag the app
but can never contradict it destructively. Naming it a projection rather than a
store is what keeps the next reader from trying to edit it as though it were
authoritative.

**Columns, and what is deliberately absent.** Store the public key, the allocated
address, a human label, and a creation timestamp. Store nothing that can be
re-derived: not the endpoint (module config), not the server's public key (read
live off the host with `wg pubkey`), not the last handshake time (observable from
`wg show`), and no private key ever. celilo#626 is the standing lesson — a stored
copy of a derivable value is one careless read away from becoming an instruction,
and the 15-minute refresher faithfully republished a frozen address until five
public names went dark.

**Revocation deletes the entry.** It does not set a flag. A disabled entry renders
identically to an absent one and is a thing that can be flipped back by accident;
the app keeps the tombstone for its own history, the provider keeps only live
peers.

### D3: The render is a union, and everything else is drift

```
   rendered [Peer] blocks  =  peers             (operator's declaration)
                            ∪ registered_peers  (the capability's projection)

   anything on the box in neither  =  DRIFT, reported, removed
```

Closed-world. This is only safe once celilo#765 lands: today the module preserves
whatever `[Peer]` blocks the host already had whenever config declares none, so
the box is authoritative and there is nothing to be closed-world about.

### D4: The app allocates, from a pool the provider reserves

Addresses are **static per peer, not by choice.** WireGuard has no DHCP and no
dynamic addressing: the server's per-peer `AllowedIPs` is crypto-key routing, so
the key → address map must be known to the server before the client connects.
There is no version of this where the address is assigned at connection time.

celilo's IPAM does not cover it, and that is already on the record.
`apps/celilo/src/ipam/allocator.ts:20-29` says `IpamZone` is aliased to
`AllocatableZone` so that "a zone celilo stops allocating for (as `vpn` is, since
the tunnel module assigns client addresses) cannot be missed here". The structure
agrees: `ip_allocations` is one row per module keyed on a UNIQUE non-null `vmid`
(`schema.ts:246`), and a VPN peer is neither a module nor a VMID holder.

**So the app allocates**, because D5 hands the config over immediately and an
address that does not exist yet cannot go in a file. Two allocators drawing from
one range would collide, so the range is split — the same way every home router
splits statics from a DHCP pool:

```
   network.control-plane-vpn.subnet     10.255.255.0/24
   ├── .1                               the server
   ├── .2  … .127   operator statics    declared by hand in `peers`
   └── .128 … .254  the manager's pool  allocated by the app, one config value
```

`client_pool` is one CIDR in wireguard's config, exposed on the capability so the
manager can hand it to the app at deploy time. `validate_config` refuses any
operator-declared peer that falls inside it, which is where a bad split is caught.

**Why a pool rather than validate-and-reject.** The app could allocate from the
whole subnet and let `registerClient` reject a collision. That fails at the wrong
time: with immediate download the user already holds a config for that address, so
a late rejection produces a file that will never work and no signal until they try
it. A pool makes the collision impossible instead of rare.

`registerClient` still validates — in-pool, not already registered, well-formed —
and throws otherwise. The pool removes the *expected* rejection, not the check.

### D5: Download immediately; provisioning is a separate axis

The config's existence and its validity are different things, so they get
different treatment. The keypair is generated **in the browser** at click time, the
public key and the app-allocated address are POSTed, and the config is assembled
and downloadable **at once**. The private key never reaches the app, the module, or
celilo — preserving the property `wireguard-config.ts` already holds.

```
     click "add device"          reconcile lands              revoked in UI
            │                          │                            │
            ▼                          ▼                            ▼
      ┌───────────┐              ┌─────────────┐              ┌───────────┐
      │  PENDING  │─────────────▶│ PROVISIONED │─────────────▶│  REVOKED  │
      │ config is │  poll        │ tunnel will │              │ tombstone │
      │ DOWNLOAD- │  interval    │ accept it   │              │ until     │
      │ ABLE now  │              └─────────────┘              │ reaped    │
      └───────────┘                                           └───────────┘
            │
            └──── registration rejected ──▶ ┌──────────┐
                                            │  FAILED  │  named, with the reason
                                            └──────────┘
```

The user installs the config while the reconcile runs, and by the time they finish
that the tunnel usually accepts it. The UI shows which state a device is in rather
than gating the download on it — a device that is downloadable but not yet
provisioned is an honest thing to display, and it is what the poll interval
actually means.

**Connectivity is not a state.** Whether a peer has ever handshaked is observable
from `wg show` on the host and is never stored (D2). If the UI shows it, it reads
it live.

### D6: A failed read is not an empty answer, and an empty answer is not a revocation

Two independent guards, because one has not been enough.

**Guard 1 — the read result is a discriminated union, not an array.**

```typescript
type ClientReadResult =
  | { status: 'read'; devices: DeviceRecord[] }
  | { status: 'unreadable'; reason: string };
```

Not `DeviceRecord[] | null`, and never a bare array with an empty fallback. The
shape has to make the mistake fail to compile. `parseInterfaceBaseline`
(`apps/celilo/src/hooks/capability-loader.ts:945`) returns `string[] | undefined`
for exactly this reason: absent and empty are different answers, and a reader that
cannot see the difference will pick the wrong one. An `unreadable` result makes the
hook throw, so it lands as a failed delivery in `celilo events` rather than as a
quiet mass revocation.

**Guard 2 — revocation is driven by tombstones, never by absence.**

The app returns explicitly revoked devices as tombstones; it does not silently drop
them. The reconcile revokes what is tombstoned. Absence from the list means "I know
nothing about this", which is not the same as "remove it".

This is defense in depth on purpose. Guard 1 alone protects against a failed poll;
it does nothing about a poll that succeeds against a half-migrated database, an app
serving from an empty volume after a bad restore, or a paginated endpoint whose
second page is never fetched. Under Guard 2 all of those are harmless. celilo#626
is the standing example of a subsystem that faithfully executed a wrong answer it
had every reason to believe.

Guard 2 is also what makes D2's projection framing safe. A restored-from-old-backup
app returns a list missing everything added since; those devices keep working and
show up as orphans in the provider's projection, rather than being revoked. The
operator can still remove any peer at any time via module config; that path is
unchanged and does not depend on the app.

### D7: Pausing the manager stops registration and revokes nothing

This falls out of D2 rather than being built. `celilo module pause
wireguard-manager` drops its bus subscriptions and `run-named-hook.ts` refuses its
non-lifecycle hooks (`skippedPaused`), so `reconcile_clients` stops running. New
devices stay PENDING and revocations stop being applied — but registrations live in
the provider's own config, so the render is unchanged and everyone's VPN keeps
working. Removing the manager likewise leaves the registrations in place, visible
and removable by the operator with `celilo module config get wireguard
registered_peers`.

### D8: `control_plane_vpn`, named for the tunnel it actually is

This tunnel is for administrative access (D9), so the capability says so.
`control_plane_vpn` also matches the two spellings already in the tree —
`control-plane-vpn` is a member of `NETWORK_ZONES`
(`apps/celilo/src/db/schema.ts:337`) and `network.control-plane-vpn.subnet` is the
key `wireguard` already writes in `on_install`. Three spellings of one concept
beats four. `client_vpn` was considered and rejected: it presumes nothing about the
use, which sounds like a virtue until the use is decided and the name stops
describing it.

Adding it is not free: `KNOWN_CAPABILITY_NAMES`, the `CapabilityRegistry`
interface, and a `_CompleteCoverage` type assertion in
`packages/capabilities/src/capability-registry.ts` are a deliberately closed set,
plus a `CAPABILITY_MODULE_MAP` entry (`capability-loader.ts:73`). Likewise
`reconcile_clients`: `HookName` is closed in `packages/capabilities/src/types.ts:118`
and mirrored in `apps/celilo/src/hooks/types.ts`,
`apps/celilo/src/manifest/contracts/v1.ts` and the Zod schema in
`apps/celilo/src/manifest/schema.ts`. A `handler` subscription would avoid the new
hook name but gets no capability injection, so it cannot call the capability — the
hook is required, not preferred.

### D9: Everyone enrolled through this UI is an administrator

`wireguard`'s `on_install` registers `client_subnet` as a TRUSTED SOURCE, which
`apps/celilo/src/services/trusted-sources.ts` defines as "an ORIGIN subnet
permitted to initiate into every managed zone". Every peer in that subnet has
fleet-wide reach, and there is no second subnet with narrower rights — this is the
control-plane VPN and that is what it is for.

Per-peer narrowing would not change it: WireGuard's server-side `AllowedIPs` is
crypto-key routing rather than access control, and celilo decided deliberately that
reach is expressed by subnet, not by interface or host
(`openspec/changes/wireguard-module/design.md` D2).

So "self-service" here means self-service **for administrators**. Two consequences
that must be written down rather than inferred:

- The `idp` group gating the manager SHALL be an administrator group. A friendly
  web form is exactly the thing that makes handing out fleet access feel routine.
- The README SHALL state that enrolling a device here makes its holder an
  administrator of the fleet.

### D10: `private_web`, a sibling capability rather than a flag

`public_web` cannot express "no public ingress", and it is not an oversight.
`register_route` on a hostname caddy does not already serve REQUIRES a
`dns_registrar` and publishes a public A record, throwing when it cannot
(`packages/capabilities/src/public-web.ts:810-833`); the docs call this
"AUTHORITATIVE and LOUD (#328)", closing the "served but silently unreachable"
anti-pattern. caddy declares `acme: provider: http` and `requires: firewall`
(`modules/caddy/manifest.yml`), and HTTP-01 structurally needs inbound :80. A
`private: true` flag would invert the capability's central invariant — the thing it
treats as a deploy failure would become the requested outcome — so this is a
sibling, the way `external_web` is a sibling.

Routing is nearly free: skip the `dns_registrar` call and use `dns_internal`, which
`createPublicWeb` already threads through as an optional (`public-web.ts:638`). The
certificate is the hard part:

| option | works | cost |
|---|---|---|
| caddy `tls internal` (Caddy's own local CA) | yes | clients must trust a CA celilo issues |
| ACME DNS-01 for a public name with no public A record | yes | `namecheap` is DDNS-only and cannot write TXT; needs a registrar extension or another registrar |
| public A record + public cert, no port-forward | no | HTTP-01 cannot validate without inbound :80 |

**`private_web` is provided by a SEPARATE MODULE — `caddy-internal` — that never
calls `exposeService`, using `tls internal`.** The CA-distribution objection has a
neat answer here specifically: the people who must trust the internal CA are exactly
the people who just downloaded a tunnel config from this app, so **the CA
certificate ships in the same bundle**.

> **Corrected during implementation.** This decision originally read "a second
> caddy deployment", which celilo cannot do: `modules.id` is the PRIMARY KEY of the
> `modules` table (`apps/celilo/src/db/schema.ts:67`), one row per module id, and
> there is no instance concept. A second deployment of `caddy` is not expressible.
>
> A separate module per role is what the tree already does everywhere —
> `technitium` vs `knot-unbound-internal`, `iptables` vs `greenwave` vs `axon` —
> and a capability may already have several provider modules (`public_web` is
> provided by both `caddy` and `authentik`). So the intent survives; only the
> mechanism was wrong, and it was wrong in a way that would have been discovered
> only when someone tried to build it.
>
> Cost is smaller than it first looks: `caddy` measures ~2819 files / 20MB with
> `node_modules`, but is **31 tracked files** — 11 scripts, 5 ansible, 3 terraform,
> a manifest and a README.

### D11: Enrolment from inside the fleet only

A device that is not yet on the VPN cannot reach a manager reachable only over the
VPN. Rather than open an internet-facing enrolment path — which would give back
everything D10 buys — enrolment happens from inside. Stated as a limitation in the
README rather than discovered by the first remote administrator.

**Amended (celilo#879, and see "Ratified during implementation" below): this is a
REACHABILITY requirement, not a placement one.** The original text said "from the
`internal` zone", and the modules encoded it as `requires.system.zone: internal`.
That is not what it needs.

### D12: Revocation takes effect at the next reconcile, and the UI says so

The poll interval IS the window in which a revoked device still has access. Either
subscribe `timer.tick.1m` (technitium already does,
`modules/technitium/manifest.yml:317`) and accept the churn, or show the pending
state and the expected time. `celilo module run-hook wireguard-manager
reconcile_clients` is the on-demand path for an urgent revocation and belongs in
the README.

## Risks / Trade-offs

- **Two moving state stores.** The app's device list and the provider's projection
  converge by polling, and this loop lags visibly. D5 puts the lag in the UI as a
  state rather than hiding it, which is the mitigation, not a fix.
- **The capability change forces a fleet-wide republish** (celilo#173). Landing the
  capability and both modules in one cycle keeps it to one pass, the same call
  `wireguard-module` D4 made.
- **A web app becomes a path to fleet access.** It cannot write to celilo, but a
  compromised app can register a client, and by D9 a client is an administrator.
  That is the accepted cost of a control-plane VPN with a self-service front end;
  the mitigations are the admin-only idp group (D9), `internal`-only reach (D11),
  and the fact that every registration is visible in `registered_peers`.
- **A pool boundary is a thing to get wrong once.** Splitting the subnet is simple
  but a badly chosen split is only caught at `validate_config`. That check is the
  whole mitigation and it must exist before the first deploy, not after.
- **Closed-world rendering is only as safe as its inputs.** D6's guards address the
  read path. They do not address a bug in the diff, which should be a pure function
  unit-tested against an explicit table of (declared, registered, on-box)
  combinations rather than only through the e2e.
- **A second caddy is a second ACME story, a second cert lifetime and a second
  thing to forget.** D10 buys isolation and pays in surface area.

## Settled during review

Every open question from the first draft has been answered and folded into the
decisions above: storage (D2), allocation and the pool (D4), immediate download
and the state machine (D5), the capability's name (D8), administrator-only
enrolment (D9), private ingress (D10), the enrolment bootstrap (D11), and
revocation latency (D12). One correction is worth recording because it changed the
design: the first draft argued that state in the app would let a restored backup
revoke devices. It would not — D6's second guard already prevents it — and that bad
argument was the main reason the draft reached for a celilo-side table.

## Ratified during implementation

Amendments the implementation raised and the operator ratified. Recorded here
because an approved design is a contract: a decision that lives only in a PR
description is one the next reader will contradict.

### D11 is about reachability; the ingress belongs in `dmz` and the app in `app`

Both modules shipped with `requires.system.zone: internal`, and `caddy-internal`'s
manifest defended it: *"a dmz-resident private ingress would be unreachable by the
only consumers it exists for"*. That conflates a PUBLIC port-forward with an
INTERNAL-SIDE ingress IP, and celilo already ships the second — the `dns_internal`
resolver has been dmz-resident and reachable from the LAN through an
IPAM-allocated `internal`-subnet DNAT since ISS-0156.

So the placement is now the same shape as the public path: `caddy-internal` in
`dmz`, `wireguard-manager` in `app` behind it. Three audiences reach the ingress,
all inside — LAN devices at `ingress_ip` (`firewall.exposeService({ ingressIp })`,
which renders one DNAT on the firewall's internal side and nothing on the external
interface), in-zone systems at its dmz address, and VPN clients as a registered
trusted source.

The reachability requirement D11 states is unchanged and is now actually met from
more places than before. The old placement could not serve a browser inside
`dmz`/`app`/`secure` at all, because the firewall's tier chain runs from
less-trusted to more-trusted — a consequence the manifest stated and accepted, and
which the correct placement simply does not have (celilo#879).

### The ownership signal is `registered_peers` existing, NOT absent-vs-empty on `peers`

D3 and celilo#765 both framed the adoption signal as "`peers` absent" versus
"`peers` declared empty". **That signal is forgeable on the installed base.**
celilo's own default-seeding already wrote `peers = []` onto the live fleet, so an
empty list there is a stored default rather than a decision — and obeying it as
"the operator wants zero peers" takes the admin tunnel down on the next deploy.

Ownership therefore keys on `registered_peers` EXISTING, which nothing can seed by
accident, and an empty `peers` on an unclaimed tunnel is REFUSED rather than
guessed at. Absent and empty remain distinct and remain gated; the distinction
simply moved to a key that cannot be forged.

This is a defence of the original intent rather than a departure from it, but it is
not the shape the brief specified, which is why it needed ratifying rather than
assuming.

### Adopted peers land in `registered_peers`, so it is not purely an app projection

D2 frames `registered_peers` as a projection of the manager app's list. After
import-on-adopt, one class of entry in it came from the BOX instead — peers
adopted off a running tunnel celilo did not previously own.

Accepted rather than given a third `adopted_peers` key: celilo#765's own text
specifies a union of declared and registered peers, a third key means a third thing
for the render and the manager to union, and an adopted peer can then be revoked
through the manager UI with no new machinery. Under D6 guard 2 the mixed origin is
harmless, since absence never revokes.

### Open, with no surface yet

After adoption and before the manager is deployed, revoking every peer means
editing `registered_peers` by hand — a key the manifest tells operators not to
touch. The window closes when the manager owns that key. No surface was invented
for it, because inventing one is a design decision and not an implementation
detail.

### D9's gate specified infrastructure that was never built

D9 says the enrolment gate is "the `idp` group gating the manager", and the
manifest and `on_install` both implemented it that way — `create_oidc_client`
with `groups: [admin_group]`. The gate was then supposed to be ENFORCED by an
authenticating ingress in front of the app: `server/src/api.ts` believed an
`X-Forwarded-User` header absolutely and said so, on the stated condition that
the ingress "MUST authenticate the request and MUST strip any client-supplied
copy of that header".

**No such ingress exists anywhere in celilo.** `caddy-internal` renders a bare
`reverse_proxy`; `RegisterReverseProxyRequest` has no field with which to ask
for authentication; the public caddy has no `forward_auth` either. So the
condition the file names was never met, in two directions at once: nobody could
sign in (the header was always absent, and every request was correctly refused),
and anyone who could reach the host could set the header and become anyone —
which by this very decision is fleet-administrator access.

The gate's MEANING is unchanged and is what D9 says it is: membership of
`admin_group` means fleet-wide reach, and it is the whole access-control story
for the control plane. Only the mechanism moved. The app now runs the OIDC
authorization-code + PKCE flow itself, verifies the resulting access token
against the issuer's JWKS, and reads the group claim out of the token it
verified — instead of believing a header something upstream was supposed to have
set. `identity_header` is deleted rather than kept as a fallback (Rule 3.9): a
fallback is precisely where the forgeable path would have survived.

Recorded here because the failure is not that the design was wrong about who
should be allowed in. It is that a decision can be correct, reviewed, typed,
deployed green and passed by its own e2e suite while resting on a component
nobody built — and that only a person opening the page found it. Full design:
`openspec/changes/wireguard-manager-app-oidc/design.md`.
