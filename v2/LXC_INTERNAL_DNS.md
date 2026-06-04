# LXC Internal DNS — born-correct nameserver + symmetric dns_internal providers

## Status

**Revised — Part 1 is now framework-level.** 2026-06-04. The original Part 1
(hand-add `nameserver = "$self:lxc_nameserver"` to each proxmox module's
`terraform/main.tf.tpl`) shipped but was wrong twice over:

1. **It broke fleet-wide redeploys.** Every existing LXC was born *without* a
   `nameserver`, so adding the attribute makes terraform plan an in-place
   **update**, which `terraform-safety.ts` (create-only guard) rejects:
   `Unsafe operation: update on proxmox_lxc.<name>`. The technitium redeploy —
   needed to fan out the Part-2 aspect — died on exactly this, and so would
   caddy/authentik/celilo-registry/forgejo on their next deploy.
2. **It was a hand-edited terraform config.** DNS-at-birth is infrastructure
   celilo owns (like vmid/target_ip/inventory), not something a module author
   should write per-template. Scattering the line across N templates is a
   footgun: a future author who forgets it (or forgets the lifecycle guard
   below) silently re-introduces the regression.

**The fix:** celilo's terraform generator injects DNS into every `proxmox_lxc`
it emits — see revised §Part 1. The per-template lines are reverted; module
authors write zero DNS terraform. Part 2 (technitium aspect) is unchanged.

Original draft 2026-06-03; design agreed in conversation.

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

### Part 1 — born correct (the generator injects `nameserver` + `lifecycle`)

Proxmox's `nameserver` field is a **space-separated primary/secondary list** —
there is no "internal" notion, just an ordered set of resolvers. celilo composes
that list (`lxc_nameserver`, in `variables/context.ts`) so the LXC has working
DNS the moment it boots, before Ansible runs:

- **primary** = the internal resolver (`dns_internal` IP). It does split-horizon
  AND recursion, so it answers both internal FQDNs and external names.
- **secondary** = the system public DNS (`dns.primary`/`dns.fallback`) — a
  fallback if the internal resolver is down.
- **bootstrap case** (the first LXC, before any `dns_internal` provider exists —
  e.g. technitium's own container): the list is just the public resolvers, so
  apt still works; once the provider is up, later LXCs get internal-first.

**The generator owns the wiring, not the templates.** `templates/generator.ts`
(`injectProxmoxLxcDns`) post-processes each terraform `.tpl` before variable
resolution and stamps, into every `resource "proxmox_lxc" "<name>" { … }`:

```hcl
resource "proxmox_lxc" "<name>" {
  nameserver = "$self:lxc_nameserver"   # only when a nameserver is computable
  lifecycle {
    ignore_changes = [nameserver]       # always
  }
  … (author's attributes, untouched)
}
```

- **`nameserver`** is injected only when `lxc_nameserver` resolves (the bootstrap
  LXC, deployed before any `dns_internal` provider, gets none and inherits the
  node default — the Part-2 aspect repairs its resolv.conf post-deploy).
- **`lifecycle { ignore_changes = [nameserver] }`** is injected *always*. This is
  the load-bearing fix for the unsafe-update flaw: it makes `nameserver`
  **birth-only** — terraform sets it at *create* and never diffs it again, so an
  existing LXC's redeploy plans no update and the create-only safety guard never
  trips. The clean contract: **terraform = birth DNS, the aspect = ongoing DNS.**
  (Existing LXCs keep their stale proxmox-config nameserver forever; that value
  only ever wrote the *initial* resolv.conf, which the aspect now owns.)

Injection is anchored on the resource's opening line — it never brace-matches the
nested `rootfs`/`network`/`features` blocks, so it's robust to attribute order
and formatting, and idempotent (a `.tf` that already declares
`ignore_changes = [nameserver]` is left untouched). It targets `proxmox_lxc`
only; `proxmox_vm` is a trivial follow-up if VMs ever land on the fleet.

**No module template mentions DNS.** The per-template `nameserver` lines added in
the first cut (caddy, authentik, technitium, celilo-registry, celilo-apt-repo,
knot-unbound-internal, homebridge, forgejo) are reverted.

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

1. ✅ `context.ts`: compute `lxc_nameserver` (space-separated list =
   internal-first else public) and inject into selfConfig; whitelist it in
   `template-validator.ts` (`AUTO_ALLOCATED_VARIABLES`).
2. ✅ `templates/generator.ts`: `injectProxmoxLxcDns` stamps `nameserver` +
   `lifecycle { ignore_changes = [nameserver] }` onto every `proxmox_lxc` block
   at generate time (terraform `.tf` files only). Unit-tested (6 cases) +
   regenerated homebridge golden + `terraform validate` confirms valid HCL.
3. ✅ Revert the per-template `nameserver` lines from the 8 module templates.
4. ✅ technitium: `dns-client-config` base-module aspect (mirror knot's role +
   `base_module_aspect` manifest block; var `dns_server_ip` →
   `$infra:main.ipv4_address`).
5. e2e (§Tests) — `cele2e build-infra` required (generator + module templates
   changed). A fresh LXC must come up with the internal resolver and `apt
   update` must succeed; the technitium aspect stamps resolv.conf on a 2nd host.
6. Redeploy technitium (now unblocked) — fans out the aspect → fixes the fleet's
   bad-DNS hosts (caddy, celilo-registry) → re-run celilo-apt-repo to DEPLOYED.

## 6. Caveat (separate issue)

If an operator builds an LXC **manually** in the Proxmox UI (not via celilo), it
still inherits the node's wrong DNS default. Out of scope here; filed so it's
not forgotten.
