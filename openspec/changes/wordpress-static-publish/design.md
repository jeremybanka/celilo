## Context

celilo serves static sites only via `public_web` (Caddy in `dmz`): it allocates
TLS, registers public + split-horizon DNS, opens firewall ingress, and lets a route
compose with `idp`, `firewall`, and app-zone reverse proxies. That is the wrong tool
for a site that must live on a third-party cPanel/SSH host, where the domain, DNS,
and TLS already exist and celilo's only job is to drop files into a subfolder.

Verified against the live target (`tangonexus.com`, WordPress on an A2/CloudLinux
cPanel account, user `theglo18`, SSH port 7822):

- Full but **unprivileged, CageFS-jailed** shell (`uid=1927`, `.cagefs`/`.clwpos`
  present). We can run shell commands and write files as the account user; we
  **cannot** run a managed daemon, bind a port, control the firewall, or join a VPN.
  This is precisely why the host is *off-fleet* — celilo can place content but
  cannot govern the box.
- Document root for the addon domain: `/home/theglo18/tangonexus.com/`, resolvable
  authoritatively from `~/.cpanel/userdata/<domain>`.
- The stock WordPress `.htaccess` has `RewriteCond %{REQUEST_FILENAME} !-f`/`!-d`, so
  a real directory `/nexus/` is served by LiteSpeed **before** WordPress's router
  runs. A probe dir served our HTML and a hashed `.js` with `text/javascript`. The
  domain's existing TLS cert covers the subfolder (same hostname).

Constraints: modules never import from the celilo backend and never hand-build SSH
(only typed `remote.ts` primitives); a headless module cannot use an SSH password
(no `sshpass` on the celilo host); capability names are a durable contract.

## Goals / Non-Goals

**Goals:**
- A systemless `external_web` provider module (`generic-cpanel-hosting-provider`)
  that publishes a built directory to a subfolder of an existing domain on a
  cPanel/SSH account celilo does not govern.
- A content module (`tango-nexus`) that targets `external_web ?? public_web` with a
  one-line change and a `route` config.
- Zero manual SSH-key handling by the operator; reuse celilo's system key.
- The smallest possible framework change: extend `remote.ts`, register one
  capability. No new infra primitive, no DB migration.

**Non-Goals:**
- Managing the host's DNS, TLS, firewall, or web server (all host-owned).
- Treating the host as a fleet system (no `DeployedSystem`, zone, IPAM, or Ansible).
- A vendor-specific integration — this is generic cPanel/SSH, not hosting.com.
- Publishing to the docroot root, or replacing the host's CMS.
- REST/WordPress-API publishing (rejected: `.js`/theme/kses friction; SFTP is
  simpler and host-agnostic).

## Decisions

### D1 — A new `external_web` capability, module-owned, mirroring publishStaticSite

`public_web` is framework-owned (`createPublicWeb`, hardwired in
`capability-loader.ts`) and inseparable from Caddy + DNS + firewall. Rather than
make it pluggable (which would force a WP/cPanel provider to stub
`register_route`/`getServerIp`/`unregister_routes` and lie in the type), we add a
separate, narrow capability with a single method whose signature matches the subset
consumers actually call:

```
publishStaticSite({ path, sourceDir, hostname }): { success, filesUploaded }
```

It loads through the existing module-owned path (`CAPABILITY_MODULE_MAP`,
dynamic-import of the provider script) exactly like `dns_registrar` — no framework
special-casing. Name `external_web` (not `static_publish`/`external_hosting`) so the
name itself carries the off-fleet warning; `hosting` is avoided because it collides
with celilo's container_service vocabulary. *Alternative considered*: extend
`public_web` with a "provider backend" — rejected as a large refactor to a
load-bearing capability for one off-fleet case.

### D2 — One provider, many accounts, resolve by hostname (no celilo routing)

The provider is namecheap-shaped on the infra axis (no `requires.system`, no zone,
no IPAM — it holds credentials for an external party) and caddy-shaped on the
service axis (it provides a web-publish capability many content modules consume).

**Critically, it is NOT one module instance per account.** celilo resolves a
capability to `allProviders[0]` — there is no domain-based routing between provider
instances, and building that is out of scope. So multi-tenancy lives *inside* one
provider, exactly like namecheap: namecheap is one `dns_registrar` holding a
`ddns_passwords` map keyed by domain, with coverage extended by the `managed_domain`
ensure — not one namecheap per domain. `external_web` mirrors this: one provider
holds an `accounts` map (credentials per cPanel account) and resolves
`hostname → account → docroot`.

Docroot resolution per publish:
1. explicit `docroot_overrides[hostname]` in provider config if present (covers
   bare-SSH hosts with no cPanel), else
2. `grep DocumentRoot ~/.cpanel/userdata/<hostname>` over SSH (authoritative on
   cPanel).

When a consumer names a `hostname` no configured account serves, the provider
throws `MissingProviderInputError` targeting its own ensure. Verified this works for
module-thrown errors: `MissingProviderInputError` is exported from
`@celilo/capabilities`, namecheap/caddy/authentik throw it from module scripts, and
`executor.ts` runs the ensure-interview then retries the hook. So onboarding a new
account (password-bootstrap + key install) reuses the existing interview/retry path
with zero new routing. Destination = `<docroot>` + `path`; one provider serves many
domains the way one Caddy serves many routes.

### D6 — Authoritative publish + split verification

`publishStaticSite` is authoritative (mirrors public_web #328): after the
tar-extract it GETs the published route and asserts 200 on a file it just wrote,
throwing otherwise — so a wrong docroot or a host not passing the subfolder through
fails the deploy loudly instead of reporting a phantom success. Verification then
splits by altitude:

- **provider `publishStaticSite`** — delivery landed (route serves 200);
- **provider `health_check`** — ongoing plumbing (key-based SSH connects, docroot
  exists + writable);
- **consumer `health_check`** — content correctness (expected page, assets resolve
  under the route base). Only the consumer knows "healthy," and it's the check that
  catches a base-path build mistake.

*Alternative considered*: make the publish fire-and-forget and rely solely on the
consumer's health_check. Rejected — a provider that "wrote files, hope it serves"
repeats the exact anti-pattern public_web #328 closed.

### D7 — A faithful off-fleet host in the cele2e topology

We add a real third-party host to the simulator rather than deferring e2e. It is
NOT a fleet member — it is a public peer of namecheap-dns/pebble/website-sim on the
`internet-external` network (`100.64.0.0/24`) with its own `SIMULATOR_IPS.CPANEL_HOST`
address, and public DNS (namecheap-dns) resolves its domain **to that IP**, not to
the customer firewall. That is faithful: the host isn't behind the customer
firewall, so no RFC1918-past-public rule is bent.

- **Base image**: reuse the `target-machine` layers (Ubuntu + systemd + sshd +
  pebble-CA trust) but the role is Apache, not a fleet Caddy.
- **Web server**: Apache2 + `mod_rewrite` serving the exact stock-WordPress
  `.htaccess` (`RewriteCond %{REQUEST_FILENAME} !-f`/`!-d` → `RewriteRule . /cms.html
  [L]`) we verified on the live host. The "CMS" is PHP-free: any unhandled path
  serves `cms.html`; a real `/nexus/` directory is not rewritten and is served
  directly. The test asserts both directions — `GET /nexus/` returns the published
  marker, `GET /anything-else` returns the CMS marker — proving the subfolder wins
  over the front controller.
- **Account**: an unprivileged user with a known password mimicking `theglo18`, so
  the e2e exercises the real password-bootstrap → system-key install → key-based
  publish flow.
- **TLS**: a static sim-CA + leaf for the domain generated at image build, baked
  into Apache, with the sim-CA added to mgmt's trust bundle (same mechanism as
  `pebble-ca.crt`). Deterministic, and faithful to a cPanel host's *pre-installed*
  cert (AutoSSL) rather than live ACME — which external_web doesn't own anyway.
- **Content under test**: a tiny in-repo fixture content module (a 2-file static
  site + a CMS-collision path) that `requires` external_web — not tango-nexus (a
  separate repo with a heavy visualizer build; that stays the live smoke).

The test reuses the celilo-website e2e shape (`net.publishModule()` → deploy →
`curl -sf --cacert … https://<domain>/nexus/` + marker + a `.js` MIME check), and in
one deploy exercises: SSH egress through the customer firewall to a public host,
the bootstrap key-install, tar-publish into a host-resolved docroot subfolder, the
Apache passthrough, correct MIME, the authoritative post-publish check, and the
consumer's HTTPS content health-check. Adding the Dockerfile/config/generator pieces
means `cele2e build-infra` is required before running it.

### D3 — Password-bootstrap → system SSH key

A headless publish cannot use a password. celilo already has a system keypair
(`ssh.public_key` in system config, private key in `~/.ssh/` on the celilo host;
`machine-add` uses exactly this). Bootstrap:

1. Onboarding collects the account password once (event-bus interview — no new
   direct CLI prompt).
2. A bootstrap step SSHes in with the password **one time** and appends
   `$system:ssh.public_key` to the remote `~/.ssh/authorized_keys` (idempotent:
   skip if already present), `chmod 700 ~/.ssh`, `600 authorized_keys`.
3. It verifies key-based SSH now works, then the password is discarded (not stored
   as a durable secret).
4. All publishes use `remote.ts` with the system private key, the account user, and
   the account port.

*Alternative considered*: operator installs celilo's pubkey via cPanel UI (most
secure, no password ever) — rejected as primary because it demands SSH-key literacy;
kept as an implicit fallback (if the key is already installed, bootstrap no-ops).

### D4 — `remote.ts` gains user / port / identityFile

Today `sshInvocation` hardcodes `root@<ipv4>` on port 22. Add optional fields to
`RemoteTarget` (or an options arg): `user` (default `root`), `port` (default 22),
`identityFile` (default: agent/system key). This is the only substantive framework
change and is backward-compatible (defaults preserve every existing call). The
provider passes `{ ipv4_address: host, user: 'theglo18', port: 7822, identityFile:
<system key> }`.

### D5 — Route mechanics live partly in the content module (base path)

The web server routes `/nexus` to our files purely by filesystem existence — no CMS
config. But two things are the **content module's** responsibility, not the
capability's:

- **Base path**: the static build must be produced with `base = route` (e.g. Astro
  `base: '/nexus'`) so asset URLs are `/nexus/app-*.js`, not `/app-*.js` (which
  would resolve to docroot root → the host CMS). So `route` feeds the build, not
  just the publish call.
- **Clean-URL subroutes**: Astro static output emits `schedule/index.html`, so real
  files exist for each route and the `!-f`/`!-d` rule serves them. Only a
  client-side-routed SPA would need a scoped `<route>/.htaccess` fallback to
  `<route>/index.html`; the provider MAY offer to write one, off by default.

The `external_web` contract stays `publishStaticSite`; the base-path build is
documented as a consumer requirement.

## Risks / Trade-offs

- **Base-path misconfig → white page / 404 assets.** A build made for `/` published
  to `/nexus` loads no assets. → Content module derives `base` from `route`; health
  check fetches `https://<hostname><route>/` and asserts 200 + that a referenced
  asset under `<route>/` also returns 200 (catches the base-path mistake, not just
  the HTML).
- **Publishing to `/` clobbers the host CMS.** → Capability hard-rejects `path: '/'`
  (spec requirement); the guardrail is in the provider, not left to the consumer.
- **Additive upload grows the subfolder over time.** → Same content-hashing bound as
  `public_web` (unchanged files keep their name); acceptable for a static site, note
  a future prune.
- **Password handled in cleartext during bootstrap.** → Used once, in-memory, never
  persisted; the whole reason bootstrap exists is to stop storing it. Passed via env
  to the SSH step, never on the command line.
- **CageFS/shared-host variance** (SSH port, whether shell is enabled vs SFTP-only,
  docroot layout). → Port and user are config; docroot has the userdata lookup +
  explicit override; if only SFTP (no shell) is available, the tar-over-ssh pipe
  degrades to an SFTP put — deferred unless a target needs it (this account has
  shell). The cele2e sim host models the shell-available case (D7); a SFTP-only sim
  is a later addition if a target needs it.
- **Two accounts.** Handled *inside* one provider (accounts map + resolve-by-
  hostname + ensure-to-onboard, D2), NOT by multiple provider instances — celilo has
  no domain routing between providers and we don't build it.

## Migration Plan

Phase-0 project (no prod data), so no data migration. Rollout order:

1. `remote.ts` user/port/identity (backward-compatible) + unit tests.
2. Register `external_web` in `capability-contract.ts`; add `external-web.ts`
   interface + validation to `@celilo/capabilities`; export from `index.ts`.
3. Add `external_web` to `CAPABILITY_MODULE_MAP`.
4. Build `generic-cpanel-hosting-provider` module (manifest, bootstrap hook, publish
   script implementing `external_web`, health check, e2e stub); unit tests green;
   `validate_manifest` clean.
5. Update `tango-nexus`: `external_web ?? public_web`, add `route` config feeding the
   Astro `base`, drop `dns_registrar`.
6. Docs: `CELILO_CORE_MODULES.md`, `CELILO_SUBSYSTEMS.md`, `GLOSSARY.md`.
7. Changeset for the workspace-package changes (`@celilo/capabilities`,
   `@celilo/cli`); module version bumps are manifest bumps, not changesets.

Rollback: the framework changes are additive and default-compatible; unregistering
the provider module removes the capability, and `tango-nexus` falls back to
`public_web`.

### D8 — Opt-in SPA deep-link fallback

Static multi-page output (Astro default) serves every deep link as a real file, so
`!-f`/`!-d` covers it and no fallback is needed. A client-side-routed SPA, however,
404s on direct-navigation/refresh to a sub-route (`/nexus/schedule` isn't a file →
falls through to WordPress → WP 404), because our subfolder has no front-controller.

So `publishStaticSite` gains an optional `spaFallback?: boolean` (default false). When
true, after the extract the provider writes a route-scoped `.htaccess`:

```apache
<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteBase <route>/
  RewriteCond %{REQUEST_FILENAME} !-f
  RewriteCond %{REQUEST_FILENAME} !-d
  RewriteRule . <route>/index.html [L]
</IfModule>
```

Apache applies the deepest `.htaccess`, so this overrides WordPress's root rules only
within `<route>` — unknown sub-paths boot the router; everything outside the route
still hits the host CMS. It is **opt-in** because always-on would convert a static
site's genuine 404s into soft 200s (bad for SEO/correctness). The provider writes the
file (the content module doesn't ship it); it is idempotent across re-publishes and
independent of the additive tar-extract.

Ergonomics: `spaFallback?` is added as an optional field on the *shared*
`PublishStaticSiteRequest` so `external_web ?? public_web` still type-checks against
an object literal — `public_web` already carries optional fields (`clientConfig`) and
simply ignores this one (a future Caddy `try_files` could honor it). tango-nexus
leaves it off (static multi-page).

## Open Questions

- e2e is IN scope — a faithful off-fleet host in the cele2e topology (D7), plus unit
  tests. The real tango-nexus remains a live manual smoke (task 6.4), not the e2e
  content-under-test (it's a heavy separate-repo build); the e2e uses a tiny fixture.
- Reuse an existing namecheap-dns test domain for the sim host, or add a dedicated
  one? (Apply-time detail; either works.)
