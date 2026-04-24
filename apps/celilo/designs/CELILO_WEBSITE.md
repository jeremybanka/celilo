# celilo.computer — Website & Module Registry

## Context

`celilo.computer` is the public home of the Celilo project. It needs to:

1. Present the project clearly — what Celilo is, the vision, how to use it
2. Host all official modules as downloadable `.netapp` files
3. Provide a proper, discoverable registry so `celilo` CLI can resolve modules by name

This is also a dogfooding test: the website and registry are themselves Celilo modules.

## Two-Module Architecture

The concerns split cleanly:

| Module | What it does | Infrastructure |
|---|---|---|
| `celilo-website` | Static documentation site (Astro) | None — uses Caddy static assets |
| `celilo-registry` | Module registry API + file storage | LXC container in `app` zone |

`celilo-website` is purely static. Caddy (`public_web`) serves it directly via `publishStaticSite`. No container needed.

`celilo-registry` needs a backend — it accepts module uploads, stores `.netapp` files, manages the sparse index, and exposes a search API. It runs as a Bun HTTP service in its own LXC, proxied by Caddy via `registerReverseProxy`. Caddy handles TLS termination; the registry service sits in the `app` zone behind it.

Both modules require `public_web` (Caddy) and `dns_registrar`.

## celilo-website Module

### Routing

```
https://celilo.computer/            → Astro static site (publishStaticSite)
```

### Static site: Astro

Astro outputs pure HTML/CSS/JS. The module follows the same pattern as Caddy:

1. **Build step** (`celilo module build celilo-website`): runs `bun install && bun run build` in the site directory, producing `dist/`. This happens at packaging time — `dist/` is what gets included in the `.netapp`. No build step at deploy time.
2. **Install step** (`on_install` hook): calls `capabilities.public_web.publishStaticSite({ path: '/', sourceDir: './dist', customDomain: config.domain })`.

The manifest `build` section:
```yaml
build:
  command: "cd site && bun install && bun run build"
  artifacts:
    - site/dist/index.html
```

Content structure (pages):
- `/` — Hero: what is Celilo, why it exists
- `/docs` — Getting started, CLI reference
- `/modules` — Browse modules (fetches from registry API client-side)
- `/vision` — Architecture philosophy

### Manifest sketch

```yaml
id: celilo-website
requires:
  capabilities:
    - name: public_web
      version: 2.0.0
    - name: dns_registrar
      version: 2.0.0
variables:
  owns:
    - name: domain
      type: string
      required: false
      default: "celilo.computer"
      source: user
      description: "Domain this website serves on (must be managed by dns_registrar)"
build:
  command: "cd site && bun install && bun run build"
  artifacts:
    - site/dist/index.html
hooks:
  validate_config:
    script: ./scripts/validate-config.ts
  on_install:
    script: ./scripts/publish.ts
  health_check:
    script: ./scripts/health-check.ts
```

No machine requirements. No secrets.

## celilo-registry Module

### Routing

```
https://celilo.computer/registry/           → Registry index root (sparse config.json)
https://celilo.computer/registry/index/     → Sparse metadata index (static JSON files)
https://celilo.computer/registry/api/v1/    → Web API (reverse-proxied to Bun service)
```

### Version format

The registry uses a compound version: `{app-version}+{pkg-revision}`.

Examples:
- `homebridge 1.4.2+1` — homebridge v1.4.2, first Celilo packaging
- `homebridge 1.4.2+2` — same homebridge, fixed Ansible playbook
- `homebridge 1.5.0+1` — new upstream, pkg revision resets to 1

**Rationale:** Follows the semantic of Debian (`1.4.2-1`), Alpine (`1.4.2-r1`), and Arch (`pkgver=1.4.2 pkgrel=1`) — all battle-tested across millions of packages. The `+` separator uses SemVer's build metadata slot, which visually signals "packaging metadata" rather than a prerelease suffix.

**Ordering:** SemVer's spec says to ignore build metadata in comparison, but Celilo implements its own version comparison that treats `+{N}` as a numeric suffix — `1.4.2+2 > 1.4.2+1`.

**Packaging revision semantics:**
- Starts at `+1` for every new upstream version
- Increments when Celilo packaging changes (Ansible, hooks, manifest) without upstream version change
- Resets to `+1` whenever the base semver changes

**Future: epochs.** If an upstream project breaks its version numbering (e.g., goes from `2.x` back to `1.x`), Debian-style epochs (`1:1.0.0+1`) allow the registry to force-advance ordering. Not needed for v1 but worth reserving the `{N}:` prefix as syntax.

### Registry index (Cargo sparse protocol)

Cargo-style sparse index regenerated on every publish:

```
/registry/index/config.json
/registry/index/1/{module-id}
/registry/index/2/{module-id}
/registry/index/ho/me/homebridge
/registry/index/ca/dd/caddy
```

Each index file is newline-delimited JSON, one object per version:

```json
{"name":"homebridge","vers":"1.4.2+1","deps":[],"cksum":"sha256:abc...","yanked":false}
{"name":"homebridge","vers":"1.5.0+1","deps":[],"cksum":"sha256:def...","yanked":false}
```

The `config.json`:

```json
{
  "dl": "https://celilo.computer/registry/api/v1/modules/{module}/{version}/download",
  "api": "https://celilo.computer/registry"
}
```

### Registry API (Bun HTTP service, port 3000)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/modules?q=&per_page=` | None | Search modules |
| `GET` | `/api/v1/modules/{name}` | None | Get module metadata |
| `GET` | `/api/v1/modules/{name}/{version}/download` | None | Download `.netapp` file |
| `PUT` | `/api/v1/modules/new` | Token | Publish a new version |
| `DELETE` | `/api/v1/modules/{name}/{version}/yank` | Token | Yank a version |
| `PUT` | `/api/v1/modules/{name}/{version}/unyank` | Token | Restore a yanked version |

Error responses always use: `{"errors": [{"detail": "..."}]}`

### Publishing protocol

Mirrors Cargo's publish format:
1. Client sends `PUT /api/v1/modules/new`
2. Body: 4-byte LE uint32 (JSON length) + JSON metadata + 4-byte LE uint32 (file length) + `.netapp` binary
3. Server validates token, metadata, and that this exact `name+version` doesn't already exist (immutable once published)
4. Server stores `.netapp` to `$DATA_DIR/{name}/{version}/{name}-{version}.netapp`
5. Server appends new version line to the sparse index file for that module
6. Server re-uploads the updated index file to Caddy via `upload_static_assets`

### Authentication

API tokens — simple and CI-friendly:

**Setup:** The admin generates one or more tokens with `openssl rand -base64 32` and stores them as a Celilo secret on the registry module:
```bash
celilo secret set celilo-registry publish_tokens "$(openssl rand -base64 32)"
```

**Storage:** The registry server reads the secret at startup, splits it on newlines (multiple tokens allowed), and SHA-256 hashes each one. Only hashes are held in memory — the raw tokens are never stored server-side.

**Usage:** Publishing clients send:
```
Authorization: <raw-token>
```
The server hashes the incoming token and checks it against the stored hashes. Match → authorized.

**Rotation:** Add or replace tokens via `celilo secret set`, then restart the registry service. Old tokens are immediately invalidated.

In v2: scoped tokens (per-module ownership), managed via a small admin UI.

### Storage layout on the registry container

```
/var/lib/celilo-registry/
├── modules/
│   ├── homebridge/
│   │   ├── 1.4.2+1/
│   │   │   └── homebridge-1.4.2+1.netapp
│   │   └── 1.5.0+1/
│   │       └── homebridge-1.5.0+1.netapp
│   └── caddy/
│       └── 2.0.0+1/
│           └── caddy-2.0.0+1.netapp
└── index/          ← sparse index files; re-uploaded to Caddy on publish
    ├── config.json
    └── ho/me/homebridge
```

### Backup

All of `/var/lib/celilo-registry/` is backed up. Losing `.netapp` files is destructive; losing the index is recoverable (regeneratable from stored files) but expensive.

### Manifest sketch

```yaml
id: celilo-registry
requires:
  capabilities:
    - name: public_web
      version: 2.0.0
    - name: dns_registrar
      version: 2.0.0
  machine:
    cpu: 1
    memory: 512
    disk: 20
    storage: local-lvm
    zone: app
secrets:
  declares:
    - name: publish_tokens
      type: string
      description: "Newline-separated raw publish tokens (server hashes before storing)"
hooks:
  on_install:
    script: ./scripts/setup.ts
  health_check:
    script: ./scripts/health-check.ts
backup:
  schedule: daily
  retention:
    count: 7
    max_age_days: 30
```

## Registry Discovery (CLI)

`celilo.computer` is the **hardcoded default registry** in the CLI binary. No capability or configuration needed to use it — `celilo module search homebridge` just works out of the box.

Additional registries can be configured for self-hosting or private use:

```bash
celilo registry add mylab https://registry.mylab.local
celilo registry list
celilo registry remove mylab
```

Using a non-default registry requires an explicit flag:
```bash
celilo module search homebridge --registry mylab
celilo module install homebridge@1.4.2+1 --registry mylab
```

**Name collision:** If `homebridge` is already installed (from any registry) and you attempt to install `homebridge` from a different registry, the CLI rejects it. Module identity is by name, not by registry origin. To switch registries for a module, uninstall first.

**Self-hosting:** Anyone can run `celilo-registry` and serve modules at their own domain. They cannot use `celilo.computer` but can configure their URL as a named registry. The protocol is identical.

## Multi-Domain Support

This is the first module that needs to serve on a domain that is **not** a subdomain of `primary_domain`. This exposes a gap across three layers: Caddy, DNS, and the capability API.

### The Gap Today

The current single-domain model assumes one root domain throughout:

```
primary_domain = "myhomelab.com"   (from dns_registrar)

www.myhomelab.com        ← Caddy's main site block
auth.myhomelab.com       ← subdomain site block (e.g., Authentik)
www.myhomelab.com/app    ← path-routed module
```

`celilo.computer` is completely outside this model — a separate domain with no relation to `primary_domain`.

### Layer 1: Caddy / `public_web` capability

The `publishStaticSite` and `registerReverseProxy` APIs need a `customDomain` parameter:

```typescript
interface PublishStaticSiteRequest {
  path: string;
  sourceDir: string;
  clientConfig?: ClientConfig;
  subdomain?: string;
  customDomain?: string;   // NEW: serve on this domain instead of hostname.primaryDomain
}
```

When `customDomain` is set, the Caddyfile generator emits a fully independent site block:

```caddyfile
# Normal route (today)
www.myhomelab.com {
  handle /lunacycle/* { ... }
}

# Custom-domain route (new)
celilo.computer {
  handle /* { root * /srv/www/celilo-website; file_server }
}
```

Caddy's automatic HTTPS kicks in for `celilo.computer` the same way it does for any other site block — no extra TLS configuration needed.

**Validation rule:** Caddy (via the `public_web` capability) must reject a `customDomain` registration if that domain is not managed by the `dns_registrar`. Registering a domain that has no DDNS management is an error — the A record won't be kept current and TLS will eventually break. The `register_route` / `publishStaticSite` / `registerReverseProxy` implementations check that `customDomain` appears in the `dns_registrar`'s list of managed domains before writing to the DB. Clear error if not:

```
Error: domain "celilo.computer" is not managed by the dns_registrar.
Add it to the Namecheap module first: celilo module config namecheap
```

The Caddyfile generator (`modules/caddy/scripts/caddyfile-generator.ts`) needs to:
1. Accept custom-domain routes from the DB
2. Emit them as separate top-level site blocks
3. Not prefix them with `hostname.primaryDomain`

The `web_routes` table needs a `custom_domain` column (nullable) alongside the existing `subdomain` column.

### Layer 2: DNS for `celilo.computer`

The Namecheap module has sovereignty over all DNS credentials. When a new domain needs DDNS management, the admin adds it directly to the Namecheap module:

```bash
celilo module config namecheap
# → add celilo.computer + its DDNS password in the interview
```

The Namecheap module stores the additional domain and its DDNS password as its own configuration. On every DDNS update, it loops through all configured domains and updates them all.

`celilo-website` carries no DNS credentials. It simply declares which domain it serves on. The Namecheap module is solely responsible for keeping that domain's A record current.

**Changes to the Namecheap module:**

```yaml
variables:
  owns:
    - name: primary_domain        # existing
      type: string
      source: user
    - name: additional_domains    # new
      type: array
      required: false
      source: user
      description: "Extra domains to keep updated via Namecheap DDNS"

secrets:
  declares:
    - name: ddns_password              # existing — for primary_domain
      type: string
    - name: additional_ddns_passwords  # new — JSON map: {"domain": "password"}
      type: string
      required: false
```

The DDNS update script updates `primary_domain` (as today) plus every entry in `additional_domains`, using the corresponding password from `additional_ddns_passwords`.

The `dns_registrar` capability's data is extended to expose all managed domains:

```yaml
provides:
  capabilities:
    - name: dns_registrar
      version: 3.0.0
      data:
        primary_domain: $self:primary_domain
        managed_domains:            # new — all domains this instance manages
          - $self:primary_domain
          - $self:additional_domains
```

This is what the `public_web` validation check queries to determine whether a `customDomain` is permitted.

### Changes required before these modules can deploy

| Component | Change | Scope |
|---|---|---|
| `modules/namecheap/manifest.yml` | Add `additional_domains` variable + `additional_ddns_passwords` secret | Small |
| `modules/namecheap/scripts/` | Update DDNS script to loop through all domains | Small |
| `dns_registrar` capability | Bump to v3.0.0, expose `managed_domains` list | Small |
| `web_routes` DB table | Add `custom_domain` column | Schema migration |
| `packages/capabilities/src/public-web.ts` | Add `customDomain` to request types + validation against `managed_domains` | Medium |
| `modules/caddy/scripts/caddyfile-generator.ts` | Emit custom-domain site blocks | Medium |
| `apps/celilo/src/` (route persistence) | Read/write `custom_domain` | Small |

## Implementation Plan

### Phase 0 — Multi-domain infrastructure (prerequisite)

1. Extend Namecheap module: `additional_domains` + `additional_ddns_passwords`, update DDNS script
2. Bump `dns_registrar` capability to v3.0.0 with `managed_domains` list
3. Add `custom_domain` column to `web_routes` DB table (schema migration)
4. Update `packages/capabilities/src/public-web.ts` — add `customDomain` to request types, validate against `dns_registrar.managed_domains`
5. Update `modules/caddy/scripts/caddyfile-generator.ts` — emit custom-domain site blocks
6. Update route persistence layer in `apps/celilo/src/` to read/write `custom_domain`
7. Write tests for new Caddyfile output shape and the `managed_domains` validation

### Phase 1 — celilo-website (static docs)
1. Create `modules/celilo-website/` directory and `manifest.yml`
2. Scaffold Astro site in `modules/celilo-website/site/`
3. Write `on_install` hook: `publishStaticSite({ customDomain: config.domain, path: '/', sourceDir: './dist' })`
4. Write content: homepage, vision, docs index

### Phase 2 — celilo-registry (registry API)
1. Create `modules/celilo-registry/` directory and `manifest.yml`
2. Write Bun HTTP server: search, download, publish, yank endpoints
3. Implement sparse index file generation and `+{pkgrev}` version comparison
4. Ansible playbook: install Bun, create systemd service, set up data directory
5. `on_install` hook: register reverse proxy with `customDomain: 'celilo.computer'` + upload initial sparse index

### Phase 3 — Celilo CLI integration
1. Add `celilo module search <query> [--registry <name>]` command
2. Add `celilo module install <id>[@version] [--registry <name>]` command
3. `celilo module publish` command: packages current dir as `.netapp` → `PUT /api/v1/modules/new`
4. `celilo registry add/list/remove` commands for managing additional registries
5. Hardcode `celilo.computer` as default registry in CLI binary

## Open Questions

1. Should the Astro site's `/modules` page call the registry API at runtime (client-side fetch), or should it be pre-built at deploy time (static generation with a fetch during build)?
   - Client-side fetch: always current, requires JS
   - Build-time generation: stale until re-deploy, works without JS

2. Should the registry sparse index files be served via Caddy static assets (good HTTP caching, 304s, ETags) or directly by the Bun service (simpler, no re-upload step on every publish)?

## Critical Files

**Phase 0 — multi-domain infrastructure (modified):**

| Path | Change |
|---|---|
| `modules/namecheap/manifest.yml` | `additional_domains` + `additional_ddns_passwords` |
| `modules/namecheap/scripts/` | Loop through all domains on DDNS update |
| `packages/capabilities/src/dns-registrar.ts` | `managed_domains` on capability data |
| `apps/celilo/src/db/schema.ts` | Add `custom_domain` column to `web_routes` |
| `packages/capabilities/src/public-web.ts` | `customDomain` on request types + validation |
| `modules/caddy/scripts/caddyfile-generator.ts` | Custom-domain site blocks |
| `apps/celilo/src/` (route persistence) | Read/write `custom_domain` |

**Phase 1–3 (created):**

| Path | Purpose |
|---|---|
| `modules/celilo-website/manifest.yml` | Website module definition |
| `modules/celilo-website/site/` | Astro project root |
| `modules/celilo-website/scripts/publish.ts` | `on_install` hook |
| `modules/celilo-registry/manifest.yml` | Registry module definition |
| `modules/celilo-registry/server/` | Bun HTTP registry server |
| `modules/celilo-registry/ansible/` | Ansible for LXC setup |
| `modules/celilo-registry/scripts/setup.ts` | `on_install` hook |
