# External Web (Off-Fleet Static Publish)

## Purpose

`external_web` publishes a built static directory to a web host celilo deploys to
but does not govern — a shared cPanel account, a jailed SSH login, someone else's
server. celilo can place files there and nothing else: the host owns the domain,
its DNS, its TLS certificate, its web server, its runtime and its uptime.

That is the whole difference from `public_web`. Both serve static files; only one
of them composes the fleet. So this capability deliberately provides none of the
fleet-composition services — no certificates, no DNS registration, no firewall
ingress, no identity provider, no reverse proxy — because on an unprivileged
account they are either already the host's or structurally impossible.

The call signature is nevertheless shared with `public_web`, so a content module
targets whichever provider the fleet has with one expression and no other change.

## Requirements

### Requirement: Off-fleet publish is a governance boundary, not a deploy boundary

The `external_web` capability SHALL publish a built static directory to a web host
that celilo **deploys to but does not govern**. "Off-fleet" means celilo can place
content on the host and has no control over anything else about it: the host owns
the domain, its DNS, its TLS certificate, its web server, its runtime, its
network, and its uptime.

A provider of `external_web` SHALL therefore NOT allocate, register, or manage any
of the fleet-composition services that `public_web` provides. Specifically it SHALL
NOT: obtain TLS certificates, register public or split-horizon DNS records, open
firewall ingress, place the site behind an `idp`, or reverse-proxy to fleet app
servers. These are either already owned by the host or structurally impossible on
an unprivileged, jailed account.

The distinction between `external_web` and `public_web` is control, not file
serving. Documentation and the capability description SHALL state the in-fleet vs
off-fleet tradeoff so a developer chooses deliberately.

#### Scenario: Provider advertises only static publishing

- **WHEN** the `external_web` provider module is inspected for what it provides
- **THEN** it exposes exactly the static-publish contract (a `publishStaticSite`
  function) and declares no `dns_registrar`, `firewall`, `idp`, `dns_internal`, or
  reverse-proxy capability

#### Scenario: A governed host is not a valid external_web target

- **WHEN** an operator considers whether a host qualifies as an `external_web`
  target
- **THEN** the criterion is that celilo cannot run a managed daemon, bind a port,
  control the firewall, or place the host on a VPN there — i.e. celilo cannot
  govern it, only place files on it

### Requirement: publishStaticSite signature parity with public_web

`external_web` SHALL expose a `publishStaticSite({ path, sourceDir, hostname })`
method with the same signature as the subset `public_web` already exposes, so a
content module can target either provider with a single expression
(`capabilities.external_web ?? capabilities.public_web`) and no other code change.

#### Scenario: Content module targets whichever provider is deployed

- **WHEN** a content module calls `(capabilities.external_web ?? capabilities.public_web).publishStaticSite({ path, sourceDir, hostname })`
- **THEN** it publishes successfully against whichever of the two providers is
  registered in the fleet, with identical call-site code

### Requirement: Routes are subfolders under an existing domain, never the root

`external_web` SHALL reject a publish whose `path` is `/`. A publish targets a
subfolder route (e.g. `/nexus`) under a domain the host already serves; the docroot
root is presumed to hold the host's own site (e.g. WordPress), and publishing to
`/` would collide with it.

The host's web server SHALL be relied upon to serve the subfolder directly because
the published files exist on disk (`RewriteCond %{REQUEST_FILENAME} !-d/!-f`
resolves a real directory before the host CMS's front controller). The provider
SHALL NOT depend on SNI, virtual hosts, or CMS configuration to route the subfolder.

#### Scenario: Root path is refused

- **WHEN** a consumer calls `publishStaticSite` with `path: '/'`
- **THEN** the call fails with a clear error naming the collision risk with the
  host's existing site, and nothing is written

#### Scenario: Subfolder is served before the host CMS

- **WHEN** files are published to `<docroot>/nexus/` and a client requests
  `https://<hostname>/nexus/`
- **THEN** the host web server serves the published `index.html` and assets
  directly, without the request reaching the host CMS's router, using the domain's
  existing TLS certificate

### Requirement: Optional SPA deep-link fallback

By default a publish serves real files only: a path with no matching file returns
the host's normal 404, so a static multi-page site keeps true 404 semantics. A
consumer MAY opt into a single-page-app fallback via
`publishStaticSite({ ..., spaFallback: true })`. When set, the provider SHALL write a
scoped `.htaccess` in the route directory that rewrites any non-existent path under
the route to the route's own `index.html`, so a client-side router boots on direct
navigation or refresh to a sub-route. The fallback SHALL be scoped to the route
subtree only and SHALL NOT affect paths outside the route (the host's own site keeps
its behavior). The default SHALL be off — the flag is opt-in precisely because it
converts genuine 404s under the route into a 200 serving `index.html`.

#### Scenario: Default preserves real 404s

- **WHEN** a publish omits `spaFallback` (or sets it false)
- **THEN** no route `.htaccess` is written, and a request to a non-existent path
  under the route returns the host's normal 404

#### Scenario: Opt-in fallback serves index.html for unknown sub-routes

- **WHEN** a publish sets `spaFallback: true`
- **THEN** the provider writes a route-scoped `.htaccess`, a request to a
  non-existent path under the route serves the route's `index.html` with 200, and
  requests outside the route are unaffected

### Requirement: A single provider resolves many accounts and domains by hostname

celilo resolves a capability to exactly one provider (`allProviders[0]`); there is
no routing between multiple providers of the same capability. Therefore a single
`external_web` provider module SHALL hold credentials for one or more hosting
accounts and SHALL resolve the correct account and document root from the
`hostname` a consumer names — it SHALL NOT rely on celilo to select between
provider instances by domain. This mirrors `dns_registrar`/namecheap: one provider,
a per-domain credential map, coverage extended by interview — not one module per
domain.

The provider SHALL resolve a domain's document root from config override first
(`docroot_overrides[hostname]`), else from the host account (e.g. cPanel userdata)
at publish time. When a consumer names a `hostname` that no configured account
serves, the provider SHALL throw `MissingProviderInputError` targeting its own
ensure so the framework runs an interview to onboard the account that owns that
hostname (password-bootstrap + system-key install), then retries the publish.

#### Scenario: Two domains on one account, two content modules

- **WHEN** two content modules publish to two different `hostname`s that both live
  on the same account
- **THEN** each is written to its own domain's document root subfolder, resolved
  independently, with a single provider instance and one set of account credentials

#### Scenario: Hostname on an unknown account triggers onboarding

- **WHEN** a consumer publishes to a `hostname` no configured account serves
- **THEN** the provider throws `MissingProviderInputError` targeting its ensure, the
  framework interviews to onboard that account, and the publish is retried and
  succeeds — with no new celilo routing logic

### Requirement: Publishing is authoritative and self-verifying

`publishStaticSite` SHALL NOT report success for a publish that did not reach
clients. After writing files, the provider SHALL verify the route is actually
served — an HTTP(S) GET of the published route returns 200 for a file it just wrote
— and SHALL throw on failure. This mirrors `public_web`'s authoritative contract:
never a success that didn't land.

Verification splits by altitude. The provider's `health_check` SHALL verify ongoing
plumbing: key-based SSH connects and the resolved docroot exists and is writable.
Verifying that the published *content* is correct (the expected page renders, assets
resolve under the route base) is the CONSUMER module's `health_check`
responsibility — only the consumer knows what "healthy" content is.

#### Scenario: Publish throws when the route does not serve

- **WHEN** files are written but a GET of the published route does not return 200
  (wrong docroot, host not passing the subfolder through)
- **THEN** `publishStaticSite` throws rather than returning success

#### Scenario: Verification responsibilities are split

- **WHEN** the provider's `health_check` runs
- **THEN** it checks key-based SSH and docroot writability, and does NOT assert on
  page content — that assertion belongs to the consumer module's `health_check`

### Requirement: Credential bootstrap by one-time password, then system SSH key

Onboarding a provider SHALL take the account password once, use it a single time to
append celilo's system-wide `ssh.public_key` to the remote account's
`~/.ssh/authorized_keys`, and then discard the password (it SHALL NOT be persisted
as a durable secret). Every subsequent publish SHALL authenticate with celilo's
existing system SSH key over the account's SSH user and port. The operator SHALL NOT
be required to generate or install SSH keys manually.

#### Scenario: Bootstrap installs the system key and drops the password

- **WHEN** the provider is onboarded with the account password
- **THEN** celilo appends its system public key to the remote `authorized_keys`
  using that password one time, confirms key-based SSH then succeeds, and does not
  store the password

#### Scenario: Publishing uses the system key, not a password

- **WHEN** a publish runs after onboarding
- **THEN** it connects over SSH using celilo's system private key with the account's
  configured user and port, and never requires the account password

### Requirement: Additive upload preserves content-hashed assets

Publishing SHALL extract the built directory into the destination additively: it
overwrites `index.html` and adds new content-hashed asset files, but does NOT wipe
the destination on each publish, so a client holding a stale `index.html` can still
fetch the hashed chunks it references.

#### Scenario: A re-publish leaves prior hashed chunks in place

- **WHEN** a new build is published over a previous one
- **THEN** the new `index.html` and its new hashed chunks are written and the prior
  build's hashed chunks remain on disk
