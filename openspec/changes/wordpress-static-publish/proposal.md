## Why

celilo can serve a static site only one way today: the `public_web` capability,
which is Caddy in the fleet's `dmz` zone — it allocates TLS, registers public and
split-horizon DNS, and opens firewall ingress. That machinery is exactly wrong for
a site that must live on a web host celilo does not own (a cPanel/SSH shared host
such as A2/hosting.com), where the domain, its DNS, and its TLS already exist and
the only thing celilo needs to do is drop static files into a subfolder of the
existing document root.

Concretely: `tangonexus.com` is a live WordPress site on a cPanel account, and we
want celilo to publish an Astro build (the `tango-nexus` content module) to a
route like `tangonexus.com/nexus` — served directly by the host's web server,
alongside WordPress, with zero WordPress integration. Verified end-to-end against
the live host: a real directory under the docroot is served before WordPress's
router ever sees the request (`RewriteCond %{REQUEST_FILENAME} !-d`), with correct
MIME for hashed JS/CSS chunks.

## What Changes

- **New `external_web` capability**: a systemless, off-fleet static-publish
  contract. One method — `publishStaticSite({ path, sourceDir, hostname })` — the
  same signature `public_web` already exposes, so a content module can target
  either provider with `capabilities.external_web ?? capabilities.public_web`. The
  capability name deliberately encodes *off-fleet*: the site is a leaf, not a
  fleet citizen. It provides static file serving only — **no** idp, firewall,
  internal DNS, reverse-proxy-to-app-server, or DNS registration (the host already
  owns the domain, DNS, and TLS).
- **New `generic-cpanel-hosting-provider` module**: holds the credentials for one
  cPanel/SSH account and implements `external_web`. Systemless (no
  `requires.system`, no zone, no IPAM) like `namecheap`; a web-publish provider
  like `caddy`. One account instance serves every domain on that account; each
  domain's docroot is auto-resolved from cPanel userdata, so consumers name only
  `{hostname, route}`.
- **Password-bootstrap → system SSH key**: onboarding takes the account password
  once, uses it a single time to append celilo's system-wide `ssh.public_key` to
  the remote `~/.ssh/authorized_keys`, then discards the password. Every publish
  thereafter authenticates with celilo's existing system key. No key management by
  the operator.
- **`remote.ts` gains non-root user, custom port, and identity-file** support
  (currently hardcodes `root@<ip>` on port 22) — the one substantive framework
  change, needed to reach a cPanel account (`theglo18@host:7822`).
- **`tango-nexus` content module** switches to `external_web ?? public_web`, gains
  a `route` config that feeds the Astro build's `base` path, and drops its unused
  `dns_registrar` requirement.
- **Route guardrail**: a subfolder route only (reject `/`), so a publish can never
  collide with WordPress at the docroot root.

## Capabilities

### New Capabilities
- `external-web`: an off-fleet static-site publish contract — hand a built
  directory to a web host celilo does not manage, served at a subfolder route
  under an already-configured domain (host owns DNS + TLS). Distinct from
  `public-web`: static serving only, no fleet composition (idp/firewall/internal
  DNS/reverse-proxy), no DNS/TLS/ingress allocation.

### Modified Capabilities
<!-- No existing spec's REQUIREMENTS change. public_web is unchanged; external_web
     mirrors its publishStaticSite signature but is a separate capability. -->

## Impact

- **Framework code**:
  - `packages/capabilities/src/remote.ts` — add optional `user` / `port` /
    `identityFile` to the SSH primitives (default remains `root@host:22`).
  - `packages/capabilities/src/capability-contract.ts` — register
    `external_web: '1.0.0'` in `CAPABILITY_CONTRACT_VERSIONS` +
    `KnownCapabilityName`.
  - `packages/capabilities/src/external-web.ts` (new) — `ExternalWebCapability`
    interface (`publishStaticSite`) + shared validation; export from `index.ts`.
  - `apps/celilo/src/hooks/capability-loader.ts` — one entry in
    `CAPABILITY_MODULE_MAP` for `external_web` (module-owned, dynamic-import path
    like `dns_registrar`).
- **New module**: `modules/generic-cpanel-hosting-provider/` — manifest (secrets +
  capability script, no `requires.system`), publish script, bootstrap/health
  hooks, e2e stub.
- **Existing module**: `tango-nexus` (in `~/hobby/tango-nexus/celilo-module/`) —
  provider swap, `route` config → Astro `base`, drop `dns_registrar`.
- **Docs**: `apps/celilo/CELILO_CORE_MODULES.md` (new module),
  `apps/celilo/CELILO_SUBSYSTEMS.md` (new capability), `GLOSSARY.md` (in-fleet vs
  off-fleet, `external_web`).
- **No** DB migration, no new infra primitive (IPAM/secrets/event-bus reused).
