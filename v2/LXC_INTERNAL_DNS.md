# LXC Internal DNS — born-correct nameserver + symmetric dns_internal providers

## Status

**Draft for review.** 2026-06-03. Design agreed in conversation; this records it
and surfaces the one open decision (variable sourcing, §4).

## Context

Deploying `celilo-apt-repo` to the proxmox `app` zone failed: the new LXC
(`10.0.20.13`) came up with `nameserver 10.0.10.53` in `/etc/resolv.conf`, which
is unreachable, so Ansible's `apt update` hung and the deploy died. The container
was otherwise healthy (up, SSH-able, internet routing fine via `ping 8.8.8.8`).

What the investigation found:

- celilo's `proxmox_lxc` terraform **does not set `nameserver`** — LXCs inherit
  whatever the Proxmox node stamps in.
- `10.0.10.53` appears **nowhere in celilo**; it's purely a Proxmox-side default.
- There are **two Proxmox nodes** (`10.0.30.102`, `10.0.30.103`) with
  possibly-divergent DNS config — so which node an LXC lands on decides its DNS.
  The working containers (`192.168.0.151`, technitium) landed on the
  correctly-configured node; `celilo-apt-repo` landed on the other.
- The `dns_internal` capability already advertises the right IP
  (technitium `server.ip` = `192.168.0.151`).
- **technitium has no `dns-client-config` aspect** — only **knot** does. So
  nothing on this fleet currently repairs an LXC's resolv.conf post-deploy. The
  working boxes got the right DNS purely from the node default at deploy time.

## Goal

Every LXC celilo provisions has a **working internal-DNS nameserver at
apt-update time**, independent of which Proxmox node it lands on, and the two
interchangeable `dns_internal` providers (technitium, knot) behave identically.

## Non-goals

- **Not** fixing the Proxmox nodes' own DNS config. A per-LXC nameserver makes
  the fleet node-independent; reverse-engineering where each node's wrong default
  lives is out of scope (tracked as a caveat issue — see §6).

## Design

### Part 1 — born correct (terraform sets `nameserver`)

Proxmox's `nameserver` field is a **space-separated primary/secondary list** —
there is no "internal" notion, just an ordered set of resolvers. celilo composes
that list so the LXC has working DNS the moment it boots, before Ansible runs:

- **primary** = the internal resolver (`dns_internal` IP). It does split-horizon
  AND recursion, so it answers both internal FQDNs and external names.
- **secondary** = the system public DNS (`dns.primary`/`dns.fallback`) — a
  fallback if the internal resolver is down.
- **bootstrap case** (the first LXC, before any `dns_internal` provider exists —
  e.g. technitium's own container): the list is just the public resolvers, so
  apt still works; once the provider is up, later LXCs get internal-first.

Touches every proxmox-container module's `terraform/main.tf.tpl`:
caddy, authentik, lunacycle, technitium, celilo-registry, celilo-apt-repo,
knot-unbound-internal, homebridge, npm-cache-node, forgejo (+ the homebridge
test fixture).

### Part 2 — stay correct + symmetric (technitium gains knot's aspect)

Give technitium the same `dns-client-config` base-module aspect knot has: it
stamps `/etc/resolv.conf` → `dns_internal` IP on **every** system in the
relevant zones (including machine-pool boxes celilo doesn't terraform). This
makes technitium and knot truly interchangeable and is the durable
steady-state guarantee. Part 1 (terraform) and Part 2 (aspect) **agree** — both
point at the `dns_internal` IP — so they never conflict.

### Tests

- Unit: the variable resolves to the `dns_internal` IP when a provider exists,
  and to `dns.primary` when it doesn't.
- e2e: a deploy onto a fresh LXC comes up with the internal resolver in
  resolv.conf and `apt update` succeeds; the technitium aspect stamps resolv.conf
  on a second host (mirroring the existing knot aspect-fanout e2e).

## 4. Open decision — how the template sources the nameserver list

The composed list (internal-first-else-public) has to come from somewhere; there
is no "capability-or-fallback" in the variable resolver today, so we pick a
mechanism. The value is a single space-separated string the template drops
straight into `nameserver = "..."`:

- **(a) infrastructure-derived variable (recommended).** Add an
  `lxc_nameserver` variable with `source: infrastructure`; the generator
  computes the space-separated list at generate time = `[dns_internal.server.ip]
  + dns.primary + dns.fallback` when the capability is registered, else just the
  public resolvers. Templates use `nameserver = "$self:lxc_nameserver"`.
  Fallback/composition logic lives in ONE place (the generator); robust to
  deploy ordering; matches the existing `source: infrastructure` pattern (e.g.
  caddy's `public_ip`).
- **(b) provider writes system config.** The `dns_internal` provider's
  `on_install` writes `system_config.internal_dns_ip`; templates read
  `$system:internal_dns_ip` (default `dns.primary` when unset). Dovetails with
  Part 2's "provider configures the fleet" instinct, but needs the resolver to
  default a missing system var, and is order-sensitive (modules deployed before
  the provider see no value).
- **(c) per-module capability variable.** Each module declares
  `derive_from: $capability:dns_internal.server.ip`. Simplest, but makes
  `dns_internal` a HARD dependency of every module and breaks the bootstrap LXC
  (no provider yet → resolve error).

Recommendation: **(a)**.

## Implementation plan

1. Generator: compute `lxc_nameserver` (space-separated list = internal-first
   else public) as an infrastructure-derived value (resolveInfrastructureVariables).
2. Each proxmox module manifest: declare `lxc_nameserver`
   (`source: infrastructure`).
3. Each `terraform/main.tf.tpl`: `nameserver = "$self:lxc_nameserver"`.
4. technitium: add the `dns-client-config` base-module aspect (mirror knot's
   role + `base_module_aspect` manifest block; `knot_server_ip` → technitium's
   `$infra:main.ipv4_address`).
5. Unit + e2e tests (§Tests).
6. Redeploy celilo-apt-repo — Part 1 makes `10.0.20.13` reconfigure to
   `192.168.0.151`, apt works, deploy completes.

## 6. Caveat (separate issue)

If an operator builds an LXC **manually** in the Proxmox UI (not via celilo), it
still inherits the node's wrong DNS default. Out of scope here; filed so it's
not forgotten.
