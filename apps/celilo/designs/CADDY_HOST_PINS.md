# Host-pins — framework mechanism for 10-net consumers of caddy-fronted hostnames (ISS-0095)

## Status

**Design for review. 2026-06-14.** A swing at ISS-0095 (high severity, "deferred as
its own work unit rather than rushed"). One surface decision flagged for the operator
(§Decision). Grounded in forgejo's already-shipped hand-rolled version.

## Context

A 10-net zone system that must reach a caddy-fronted hostname **server-side** — e.g.
forgejo's OIDC back-channel to `https://auth.<domain>`, lunacycle's JWKS fetch — can't
use a bare IP (OIDC validates the issuer string; the TLS cert is for that name) and
can't use the shared internal resolver (it answers the firewall natIp, unroutable from
inside the zones; conflating LAN devices + zone systems on one answer is the root of
ISS-0094's ping-pong). The fix (ISS-0095): pin the hostname → **caddy's zone IP** in the
consumer's local `/etc/hosts`. caddy's zone IP, not authentik's — caddy TLS-terminates
`auth.<domain>` (the ACME cert lives on caddy; authentik is plain-HTTP behind it), so a
client of `https://auth.<domain>` must reach caddy.

**forgejo already does exactly this, hand-rolled** (`modules/forgejo/ansible/roles/
forgejo/tasks/main.yml.tpl`):

```yaml
- name: Pin auth hostname to caddy's DMZ ingress in /etc/hosts (ISS-0095)
  ansible.builtin.lineinfile:
    path: /etc/hosts
    regexp: '\s{{ idp_auth_host }}$'
    line: "{{ idp_dmz_ip }} {{ idp_auth_host }}"
    state: present
    unsafe_writes: true        # /etc/hosts is a bind-mount in containers → atomic rename EBUSY
  when:
    - idp_dmz_ip | default('') | length > 0
    - idp_auth_host | default('') | length > 0
```

`idp_dmz_ip` = caddy's DMZ ingress (via the public_web→idp dmz_ip chain), `idp_auth_host`
= hostname of `idp_auth_url` (`$capability:idp.auth_url`). Both are values the module
**already derives**. ISS-0095's real ask is to **generalize this so the next consumer
(lunacycle) doesn't copy-paste it** — "the framework writes the host entry, not each
module hand-rolling it."

**The copy-paste has already started.** As of `3f30188` (workstream A), forgejo-runner
hand-rolls the *same* pin to register against the forge FQDN before the shared resolver
is wired — a second hand-rolled instance of this exact lineinfile, in a second module.
That is two copies now, which is precisely the drift Option A prevents: the runner is the
template for "the next consumer copies forgejo's task verbatim," and it would migrate off
its hand-rolled pin the same way (delete the task, declare `host_pins`).

## Decision (flagged for operator)

Three surfaces; **recommend Option A.**

**Option A — manifest `host_pins:` declaration → framework-generated lineinfile (RECOMMENDED).**
A module declares the pins it needs; celilo's generator emits the idempotent task into
that module's playbook:

```yaml
# in a consuming module's manifest.yml
host_pins:
  - host: $self:idp_auth_url      # bare $self ref the module already derives (a URL or FQDN)
    ip:   $self:idp_dmz_ip        # caddy's reachable zone IP (public_web.dmz_ip chain)
```

The generator extracts the hostname from `host` (URL or bare FQDN), and emits forgejo's
exact lineinfile (`unsafe_writes`, idempotent `regexp`, both-present guard). forgejo
migrates by *deleting* its hand-rolled task and adding two lines of manifest; lunacycle
adds the same.
- **Pros:** explicit + operator-visible (it's in the manifest, no hidden injection — per
  project norms); per-module (no cross-system "which system needs which pin" data-flow
  problem); framework-owned (the task is generated once, not copy-pasted); reuses the
  values modules already derive (no new capability plumbing).
- **Cons:** each consumer must declare it (but that's the explicitness we want).

**Option B — a base_module_aspect (like `dns-client-config`) owned by caddy/public_web.**
A role that runs on every system and pins caddy-fronted names. *Rejected for now:* the
pins are consumer-specific (only systems that talk to a fronted name server-side need
them), so a run-on-every-system aspect needs per-system "which fronted deps does this
system have" data — a harder data-flow than the value already sitting in each consumer's
host_vars. Elegant but heavier; revisit if many modules need it.

**Option C — status quo (per-module hand-rolled).** Rejected — the issue exists to end
this; lunacycle would copy forgejo's task verbatim.

## Why caddy's zone IP, and the bare-ref gotcha

- Target is `public_web.dmz_ip` (caddy), NOT authentik's app-zone IP — caddy terminates
  the TLS for the fronted name. The module already has this as a derived var (forgejo's
  `idp_dmz_ip`).
- `host` / `ip` must be **bare `$self:`/`$capability:` refs**, not embedded templates — a
  cross-capability derive resolves a bare ref, not `"prefix-${...}"` (the ISS-0114/0115
  bare-vs-embedded rule). The schema should validate this.

## Implementation plan

1. **Schema** (`apps/celilo/src/manifest/schema.ts`): add `host_pins?: { host: string; ip:
   string }[]`, values validated as bare refs.
2. **Generator** (the ansible/playbook emission path): for each pin, emit the lineinfile
   task (forgejo's exact shape), with the hostname extracted from `host` via
   `urlsplit('hostname')` when it's a URL. Lands as a base/early task so it precedes any
   task that resolves the fronted name.
3. **Migrate forgejo AND forgejo-runner**: delete both hand-rolled tasks (forgejo's OIDC
   pin and the runner's forge-FQDN pin from `3f30188`); declare `host_pins` on each.
   (Parallel-work note: both are workstream A's modules — coordinate / do this when their
   trees are quiet.)
4. **Wire lunacycle** (separate repo): declare `host_pins` for `auth.lunacycle.net`.
5. **e2e recurrence gate** (ISS-0095 acceptance): a zone consumer resolves its issuer via
   the injected pin **while the shared resolver returns natIp** — proving the two layers
   are decoupled. Caveat from the ticket: most e2e use knot-unbound as `dns_internal`;
   the test must not silently depend on knot serving the zone view.

## Testing

- Unit: generator emits the correct lineinfile for a `host_pins` entry (URL host → hostname
  extracted; bare-FQDN host passes through; bare-ref validation rejects embedded templates).
- The e2e gate above (Phase 5) is the integration proof.

## Critical files

- `apps/celilo/src/manifest/schema.ts` — `host_pins` field
- the ansible generator (playbook/task emission) — emit the lineinfile
- `modules/forgejo/ansible/.../main.yml.tpl` + manifest — migrate off hand-rolled OIDC pin (coordinate w/ workstream A)
- `modules/forgejo-runner/ansible/.../main.yml.tpl` + manifest — migrate off the hand-rolled forge-FQDN pin (`3f30188`)
- lunacycle manifest (separate repo)

## Related

- Issues: ISS-0095 (this), ISS-0094 (caddy→natIp; this is the companion that makes 0094
  safe to deploy), ISS-0114/0115 (the bare-ref rule + capability-chain), ISS-0096.
- Docs: v2/INTERNAL_ZONE_SERVICE_DNS.md, openspec/specs/internal-dns-split-horizon/spec.md.
