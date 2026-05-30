# Network Config Ownership — Progressive Zone Disclosure

## Status

**Draft — revised 2026-05-29 after operator review.** Prerequisite for
[CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md](./CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md).
Spun out of the bootstrap design review, where the operator's call was:

> "We should move all questions out of celilo-mgmt. I think the only
> ones left have to do with networks. These will be moved to firewall
> modules. We should create a design for this."

## North-star

A management server should come up knowing only the network it is
actually sitting on, and grow its reach as the operator deploys the
modules that provide new networks:

- **Right after celilo-mgmt is installed**, exactly one zone exists:
  `internal` — the LAN the management box is plugged into, *discovered*
  from the box itself. From this point the operator can deploy modules
  destined for `internal` (e.g. `homebridge`). The install itself
  installs **no** additional modules — it only makes them
  *deployable*.
- **`dmz`, `app`, and `secure` do not exist yet.** They come into being
  only when a firewall-capable module (`iptables`) is deployed and the
  operator designates the additional networks that firewall provides.
  Until then, a deploy targeting those zones correctly fails with "zone
  not configured."

This replaces the old model where celilo-mgmt declared all four zones'
subnets as its own variables and seeded them with hardcoded defaults.

## The problem being fixed

`celilo-mgmt` — the module that *is* the management server — currently
owns network topology as its own configuration:

- `modules/celilo-mgmt/manifest.yml:109-135` declares
  `network_dmz_subnet`, `network_app_subnet`, `network_secure_subnet`,
  `network_internal_subnet` (all `required: true, source: user`, each
  with a hardcoded default).
- `manifest.yml:95-107` declares `dns_primary` / `dns_fallback`.
- `manifest.yml:137-141` declares `ssh_public_key`
  (`required: true`, **no default** — the only such variable).
- `modules/celilo-mgmt/scripts/on_install.ts:60-70` shovels all of
  these into the `systemConfig` table via `celilo system apply-config`.

Two things are wrong with this:

1. **Wrong owner.** Subnets/VLANs/gateways are a *network* concern. The
   management server became the dumping ground only because it happens
   to be the first module deployed.
2. **Forced interactive deploy.** `celilo module deploy` runs a
   config/secrets interview over the event bus with no
   `--non-interactive` flag
   (`apps/celilo/src/cli/commands/module-deploy.ts:19-23`). The
   interview prompts only for variables that are **required AND have no
   default AND aren't already set** — which is exactly
   `ssh_public_key`. That single unanswered question forces an
   interactive deploy and blocks a silent `apt install
   celilo-bootstrap`.

## How config seeding works today (the mechanism we're changing)

- `celilo system init` → `initializeSystem()`
  (`apps/celilo/src/services/system-init.ts:151-208`) merges
  `getDefaultConfiguration()` — which reads every `default` from
  `schemas/system_config.json` (`system-init.ts:63-74`) — with any
  overrides and writes **all** keys into the `systemConfig` table
  (lines 190-205).
- `celilo system apply-config` also routes through `initializeSystem()`
  (`system-apply-config.ts:118`), so it seeds defaults too.
- The base celilo deb's postinst runs `celilo system init
  --accept-defaults` (`packaging/celilo/scripts/postinst:60`) at install
  time.
- IPAM reads `network.{zone}.subnet` straight from the table
  (`apps/celilo/src/ipam/allocator.ts:60-72`); there is **no runtime
  fallback to the schema**. If the row is absent, it throws "zone not
  configured" (allocator.ts:69).

The key realization: that last behavior is exactly the gate we want.
**If `dmz`/`app`/`secure` are simply never seeded, deploys to them fail
correctly — no new gating code needed.** The work is to stop seeding
network addressing and to discover `internal` + DNS instead.

## Foundational decisions

### D1. Progressive zone disclosure

At any moment, the set of deployable zones equals the set of
`network.{zone}.subnet` rows present in `systemConfig`. After
celilo-mgmt install that set is `{internal}`. Deploying `iptables`
(see D6) adds rows for the networks it provides, expanding the set.
No code enforces this beyond IPAM's existing "absent row → throw"
(allocator.ts:69) and the zone list it iterates
(`IPAM_ZONES`, allocator.ts:21).

### D2. Network/DNS addressing is never defaulted

- Remove the hardcoded `default` values for
  `network.{dmz,app,secure}.{subnet,gateway,vlan}` and
  `dns.{primary,fallback}` from `schemas/system_config.json`
  (`system_config.json:13-99`). These keys remain *valid* (for
  validation) but carry no default, so `getDefaultConfiguration()`
  stops emitting them and `system init` stops seeding them.
- `network.internal.{subnet,gateway}` are likewise **not** defaulted —
  they are discovered (D3).
- **Keep `network.bridge`** (`system_config.json:8-12`, default
  `vmbr0`): it's a Proxmox `container_service` concept, not a zone
  address, and is still needed for container deploys.
- Net effect: a freshly `system init`'d box has **no** `network.*`
  zone rows and **no** `dns.*` rows. Those arrive via discovery (D3)
  and firewall deployment (D6).

### D3. celilo-mgmt discovers `internal` + DNS at install

celilo-mgmt's `on_install` (which runs against the management box
itself — celilo-mgmt deploys to the local host / machine pool, never a
remote target) discovers and writes:

- **`network.internal.subnet`** ← the primary interface's CIDR (the
  interface carrying the default route).
- **`network.internal.gateway`** ← the default route's gateway.
- `internal` is treated as **untagged** (no VLAN row).
- **`dns.primary`** ← the box's current first resolver from
  `/etc/resolv.conf`.
- **`dns.fallback`** ← the box's second resolver if present, else
  `1.1.1.1`.

Discovery is logged loudly (operator-visible — it is not silent magic):
on_install prints exactly what it discovered and wrote.

This satisfies "DNS must be configured before we can deploy a machine":
celilo-mgmt is the first module deployed, so DNS is set before any
subsequent deploy.

### D4. celilo owns the fleet SSH key

celilo — not a module variable, not an interview answer — owns an
ed25519 keypair it uses to reach managed machines and provision LXCs:

- Generated under `/var/celilo/.ssh/id_ed25519` if absent (during
  celilo-mgmt install, alongside D3 discovery).
- The public key is recorded as `ssh.public_key` in `systemConfig`.
- celilo's deploy/provision machinery reads `ssh.public_key` from
  system config when deploying machines / provisioning containers.
- on_install prints the generated public key with guidance: "add this
  key to the machines you want celilo to manage."

This is consistent with how the operator framed it: *celilo* stores the
key and uses it; it is not a celilo-mgmt deploy question.

### D5. celilo-mgmt sheds its network / DNS / ssh-key variables

Remove `network_{dmz,app,secure,internal}_subnet`, `dns_primary`,
`dns_fallback`, and `ssh_public_key` from celilo-mgmt's `manifest.yml`,
`on_install.ts` (the apply-config block at 60-70 is replaced by the
discovery in D3/D4), and `celilo/types.d.ts`. After removal, every
remaining celilo-mgmt user variable (`db_path`, `event_bus_socket`,
`listen_port`, `install_docker`, `install_terraform`) has a default →
**empty interview → non-interactive deploy** — the unblock the
bootstrap package needs.

### D6. The firewall module provides additional networks

`iptables` is the only module that provides new networks (the operator
confirmed `greenwave` — the upstream ISP router — does not). When
`iptables` is deployed, for each additional network it bridges, the
operator designates a zone (`dmz`, `app`, or `secure`) and supplies its
addressing. iptables writes `network.{zone}.{subnet,gateway,vlan}` into
`systemConfig` (the same apply-config mechanism celilo-mgmt uses today,
relocated to where it belongs). IPAM can then allocate in those zones.

Concretely, iptables grows a variable describing the networks it
provides — each entry pairing a zone with its subnet/gateway/vlan — and
a hook that applies them to system config. (Today iptables only derives
per-zone *interface* IPs from `$machine:zone_ip`,
`iptables/manifest.yml:39-61`; this adds the *zone definitions* those
interfaces serve.)

### D7. `dns_internal` handoff

When a module providing the `dns_internal` capability (e.g.
`knot-unbound-internal`) is deployed, `dns.primary` is repointed at that
system, so the fleet resolves internal names through it. The discovered
upstream resolver (D3) becomes the resolver-of-last-resort / fallback.
The mechanism (provider hook writing `dns.primary`, vs. a framework
reaction to capability registration) is settled in Phase 3.

## Deferred / circle-back

- **DHCP coordination in `internal`.** The discovered `internal` subnet
  is a real LAN that very likely already has a DHCP server with its own
  opinion about address assignment. IPAM allocating static IPs there
  risks collisions. This needs a coordination strategy (reservation
  range, DHCP-aware allocation, or operator-declared static range). The
  operator explicitly flagged this to revisit — it is **out of scope
  for this doc** but recorded here so it isn't lost.
- **Consolidating `system init` into celilo-mgmt.** The operator noted
  there may be little reason to keep `system init` as a step separate
  from installing celilo-mgmt. We keep both for now: a bare CLI-only
  `celilo` client still needs initialized DB/state without becoming a
  management server. Worth revisiting if that client use case fades.

## Implementation plan

**Phase 1 — stop defaulting; celilo-mgmt discovers `internal` + DNS +
key.**
- Remove the `default` values for `network.{dmz,app,secure}.*` and
  `dns.*` from `schemas/system_config.json` (D2). Keep
  `network.bridge`.
- Replace celilo-mgmt's `on_install` apply-config block (60-70) with:
  interface/route discovery → `network.internal.{subnet,gateway}`;
  resolv.conf discovery → `dns.{primary,fallback}`; ensure
  `/var/celilo/.ssh/id_ed25519` exists → `ssh.public_key`. Log all of
  it.
- Strip the shed variables from celilo-mgmt `manifest.yml` +
  `celilo/types.d.ts` (D5).
- **Done when**: `celilo module deploy celilo-mgmt` runs with no TTY
  and no responder; afterward `systemConfig` has exactly
  `network.internal.*`, `dns.*`, `ssh.public_key` (no dmz/app/secure);
  a container module targeting `internal` allocates an IP, and one
  targeting `dmz` fails with "zone not configured."

**Phase 2 — iptables provides networks.**
- Add the provided-networks variable + apply-config hook to `iptables`
  (D6).
- e2e: deploy iptables providing a `dmz` network; assert
  `network.dmz.subnet` appears in system config and a container in
  `dmz` then allocates from it.
- **Done when**: deploying iptables unlocks the zones it provides and
  IPAM allocates there.

**Phase 3 — `dns_internal` handoff.**
- When a `dns_internal` provider deploys, repoint `dns.primary` (D7).
- e2e: after `knot-unbound-internal` deploys, `dns.primary` resolves to
  knot.

**Phase 4 — unblocks bootstrap.**
- With celilo-mgmt question-free, CELILO_BOOTSTRAP_VIRTUAL_PACKAGE's
  postinst is just: `module import celilo-mgmt` → `machine add`
  localhost → `earmark` → `module deploy celilo-mgmt` (silent).
  Discovery (D3/D4) happens inside the deploy. No responder, no new
  flag.

## Testing strategy

- celilo-mgmt: integration test asserting deploy emits **no**
  `config.required.*` bus events (empty interview), and that post-deploy
  system config contains `network.internal.*` + `dns.*` +
  `ssh.public_key` and **not** dmz/app/secure.
- IPAM: a test that allocation in `internal` succeeds and allocation in
  `dmz` throws "zone not configured" before any firewall is deployed.
- `zero-config.test.ts`
  (`apps/celilo/test-integration/module/zero-config.test.ts`) currently
  seeds network config before IPAM — update it to the
  discovery/progressive-disclosure reality.
- iptables (Phase 2) + dns_internal (Phase 3) e2e per their "done when."

## Critical files

**Modified:**
- `apps/celilo/schemas/system_config.json` — drop dmz/app/secure +
  dns defaults; keep `network.bridge`.
- `modules/celilo-mgmt/manifest.yml` — remove the shed variables.
- `modules/celilo-mgmt/scripts/on_install.ts` — replace apply-config
  block with discovery (internal subnet/gateway, DNS, ssh key).
- `modules/celilo-mgmt/celilo/types.d.ts` — drop the fields.
- `modules/iptables/manifest.yml` + `modules/iptables/scripts/` —
  provided-networks variable + apply-config hook (Phase 2).

**Reference (load-bearing, mostly unchanged):**
- `apps/celilo/src/services/system-init.ts:63-74,151-208` — default
  emission + seeding (network/dns defaults disappear once removed from
  the schema).
- `apps/celilo/src/ipam/allocator.ts:21,60-72` — table read + zone
  list; the existing "absent row → throw" is the gate.
- `packaging/celilo/scripts/postinst:60` — base deb's `system init`.

## Related

- [[v2/CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md]] — the consumer; this
  design is its prerequisite.
- [[v2/CELILO_APT_PACKAGE.md]] — the base package whose postinst runs
  `system init`.
- [[v2/MANAGEMENT_AS_NETAPP.md]] — where celilo-mgmt's current
  variable-ownership came from.
- [[v2/CELILO_BASE.md]] — base-module aspects; `knot-unbound-internal`
  (the `dns_internal` provider relevant to D7) ships its first aspect
  there.
- [[project-celilo-install-pattern]] — install pattern context.
