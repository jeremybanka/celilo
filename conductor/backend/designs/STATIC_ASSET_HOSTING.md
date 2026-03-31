# Static Asset Hosting via public_web Capability

## Context

Web applications typically have two components: static assets (HTML, CSS, JS, images) and an application server (API). The conventional approach is to deploy a dedicated web server per application to serve static files, then reverse-proxy API traffic to the app server.

In a home lab environment with a single public-facing Caddy instance in the DMZ, this means each web app would need its own Caddy/Nginx container just to serve static files -- adding extra containers, TLS termination, memory overhead, and operational complexity for what amounts to file serving.

## User's Vision

Deploy `lunacycle` (a React SPA + Bun API server) at `www.iamtheinternet.org/lunacycle` where:
- `/lunacycle` serves the built SPA static assets
- `/lunacycle/api` reverse-proxies to the application server

Instead of standing up a second web server, the main Caddy instance should serve static assets directly. This pattern should be reusable for any future web application module.

## Problem Statement

Currently, `public_web` is a one-way capability: it advertises that a web server exists and where it lives. There is no mechanism for consumer modules to say "please serve these files" or "please add this route." Each web app must either:

1. **Run its own web server** -- wasteful for static files
2. **Manually edit Caddy's config** -- breaks the module abstraction

We need a way for application modules to push routing and asset-hosting requests to the `public_web` provider.

## Design: Push-Based Route & Asset Registration

### Core Concept

Consumer modules call capability functions on `public_web` during their `on_install` hook to register routes and upload static assets. This follows the existing capability flow direction: consumers call INTO capabilities, never the reverse.

Caddy (the `public_web` provider) exposes two capability functions:

1. **`register_route()`** -- adds a route to the Caddyfile and reloads
2. **`upload_static_assets()`** -- receives files, validates them, copies them into Caddy's own managed directory, and hashes them for integrity

Caddy retains full control of its own filesystem. Consumer modules specify only a slug (folder name), not a full path.

### Capability Functions

```typescript
// Caddy's public_web capability functions

interface RegisterRouteRequest {
  slug: string;          // e.g., "lunacycle" -- used as folder name and route identifier
  type: 'static' | 'reverse_proxy';
  path: string;          // e.g., "/lunacycle" or "/lunacycle/api"
  // For reverse_proxy:
  target_host?: string;  // IP of the app server
  target_port?: number;  // Port of the app server
  websocket?: boolean;   // Enable WebSocket upgrade support
}

interface UploadStaticAssetsRequest {
  slug: string;          // Must match a registered static route's slug
  source_dir: string;    // Local path to built assets (on the management host)
}

interface RegisterRouteResult {
  success: boolean;
  caddy_path: string;    // e.g., "/srv/www/lunacycle" (for static routes)
}

interface UploadStaticAssetsResult {
  success: boolean;
  files_uploaded: number;
  content_hash: string;  // SHA-256 of all uploaded files for integrity verification
}
```

### How It Works

```
1. Module Build (lunacycle)
   ┌─────────────────────────────────┐
   │ conductor module build lunacycle│
   │                                 │
   │ - Run build.script (pnpm build) │
   │ - Collect build artifacts       │
   │   (dist/client/*, dist/server)  │
   └────────────┬────────────────────┘
                │
2. Module Deploy (lunacycle)
   ┌────────────▼────────────────────┐
   │ conductor module deploy lunacycle│
   │                                 │
   │ Ansible playbook:               │
   │ - Install Bun runtime           │
   │ - Deploy server binary          │
   │ - Create /var/lib/lunacycle/    │
   │ - Configure systemd service     │
   │ - Start app server              │
   └────────────┬────────────────────┘
                │
3. on_install Hook (lunacycle)
   ┌────────────▼────────────────────┐
   │ Lunacycle's on_install hook     │
   │                                 │
   │ Calls public_web capability:    │
   │                                 │
   │ 1. register_route({             │
   │      slug: 'lunacycle',         │
   │      type: 'static',           │
   │      path: '/lunacycle'         │
   │    })                           │
   │                                 │
   │ 2. register_route({             │
   │      slug: 'lunacycle',         │
   │      type: 'reverse_proxy',    │
   │      path: '/lunacycle/api',    │
   │      target_host: <own IP>,     │
   │      target_port: 3000,         │
   │      websocket: true            │
   │    })                           │
   │                                 │
   │ 3. upload_static_assets({       │
   │      slug: 'lunacycle',         │
   │      source_dir: '<artifacts>/  │
   │        dist/client'             │
   │    })                           │
   └─────────────────────────────────┘
                │
4. Caddy Processes Requests
   ┌────────────▼────────────────────┐
   │ public_web capability functions │
   │                                 │
   │ register_route():               │
   │ - Validate slug (kebab-case)    │
   │ - Check path not already taken  │
   │ - Store route in Caddy's config │
   │   database/state                │
   │ - Regenerate Caddyfile          │
   │ - Reload Caddy                  │
   │                                 │
   │ upload_static_assets():         │
   │ - Validate slug matches a       │
   │   registered static route       │
   │ - Copy files to Caddy-managed   │
   │   /srv/www/{slug}/              │
   │ - Hash all files (SHA-256)      │
   │ - Set ownership to caddy:caddy  │
   │ - Return content hash           │
   └─────────────────────────────────┘
```

### Caddy's Filesystem Control

Caddy owns `/srv/www/` entirely. When `upload_static_assets()` is called:

1. Caddy validates the slug is kebab-case and matches a registered static route
2. Caddy creates `/srv/www/{slug}/` with `caddy:caddy` ownership
3. Files are copied from the source directory into the Caddy-managed path
4. Caddy hashes all files for integrity verification
5. Old files in the slug directory are removed (clean replacement)

The consumer module never directly touches Caddy's filesystem. It only provides a source directory and a slug. Caddy decides where files go, what permissions they get, and validates the content.

### Generated Caddyfile

After route registration, Caddy regenerates its Caddyfile:

```
# Caddyfile (generated by Caddy after route registration)
{
    email admin@iamtheinternet.org
}

www.iamtheinternet.org {

    # lunacycle API proxy (more specific path first)
    handle /lunacycle/api/* {
        reverse_proxy 10.0.20.X:3000 {
            # WebSocket support
            transport http {
                versions h2c 2
            }
        }
    }

    # lunacycle static assets
    handle_path /lunacycle/* {
        root * /srv/www/lunacycle
        file_server
    }

    # Default handler (catch-all)
    respond "Caddy reverse proxy is running"
}

:2019 {
    bind 127.0.0.1
}
```

**Key detail:** `handle_path` strips the prefix before serving files, so `/lunacycle/index.html` maps to `/srv/www/lunacycle/index.html`. `handle` (without `_path`) preserves the path, which is what the API server expects.

Routes are sorted by path specificity (longest path first) to ensure correct matching.

### Route Validation

When `register_route()` is called, Caddy validates:

- **Slug format**: Must be kebab-case (`^[a-z0-9]+(-[a-z0-9]+)*$`)
- **Path uniqueness**: No two modules can claim the same path prefix
- **Path format**: Must start with `/`, no trailing slash
- **Required fields**: `reverse_proxy` routes must have `target_host` and `target_port`

### Unregistration

When a module is removed (`conductor module remove lunacycle`), its `on_uninstall` hook calls:

```typescript
public_web.unregister_routes({ slug: 'lunacycle' });
```

This removes all routes for that slug, deletes `/srv/www/lunacycle/`, regenerates the Caddyfile, and reloads Caddy.

### Lunacycle Module

```yaml
# conductor/modules/lunacycle/manifest.yml
id: lunacycle
name: LunaCycle
version: 1.0.0
description: Family task management with lunar rhythm integration

requires:
  capabilities:
    - name: public_web
      version: 2.0.0

resources:
  machine:
    cpu: 1
    memory: 512
    disk: 10
    zone: app

  ansible:
    - playbook.yml.tpl

variables:
  declares:
    - name: app_port
      type: integer
      required: false
      description: Port for the LunaCycle API server
      source: user
      default: 3000

    - name: target_node
      type: string
      required: false
      description: Proxmox node (auto-derived)
      source: infrastructure

    - name: lxc_template
      type: string
      required: false
      description: LXC template path (auto-derived)
      source: infrastructure

hooks:
  on_install:
    script: ./scripts/setup-web.ts
    timeout: 60000
  on_uninstall:
    script: ./scripts/teardown-web.ts
    timeout: 30000

build:
  script: ./scripts/build.sh
  artifacts:
    - dist/client
    - dist/server
```

### Lunacycle on_install Hook

```typescript
// modules/lunacycle/scripts/setup-web.ts
import type { HookContext } from '@conductor/hooks';

export default async function setupWeb(context: HookContext) {
  const { capabilities, config } = context;
  const publicWeb = capabilities.public_web;

  // Register static asset route
  await publicWeb.register_route({
    slug: 'lunacycle',
    type: 'static',
    path: '/lunacycle',
  });

  // Register API reverse proxy route
  await publicWeb.register_route({
    slug: 'lunacycle',
    type: 'reverse_proxy',
    path: '/lunacycle/api',
    target_host: config.container_ip,
    target_port: config.app_port,
    websocket: true,
  });

  // Upload built static assets to Caddy
  await publicWeb.upload_static_assets({
    slug: 'lunacycle',
    source_dir: context.buildArtifactsDir + '/dist/client',
  });
}
```

### Database Persistence

Lunacycle uses SQLite at `./db.sqlite`. The Ansible playbook creates `/var/lib/lunacycle/` as the working directory. The app creates the database on first run via Drizzle ORM migrations. This directory persists across redeploys; only the server binary gets replaced.

```yaml
# In lunacycle's Ansible tasks
- name: Create data directory
  ansible.builtin.file:
    path: /var/lib/lunacycle
    state: directory
    owner: lunacycle
    group: lunacycle
    mode: "0755"
```

The systemd service sets `WorkingDirectory=/var/lib/lunacycle` so the relative `db.sqlite` path lands there.

### Build Script

```bash
#!/usr/bin/env bash
# modules/lunacycle/scripts/build.sh
set -euo pipefail

# Build from the lunacycle source repository
# LUNACYCLE_SOURCE_DIR is set by conductor based on module config
cd "${LUNACYCLE_SOURCE_DIR}"

pnpm install --frozen-lockfile
pnpm build
```

### SPA Base Path

Lunacycle's Vite config must set `base: '/lunacycle/'` so that asset references in the HTML use the correct prefix. This is a change to the lunacycle app itself:

```typescript
// vite.config.ts
export default defineConfig({
  base: '/lunacycle/',
  // ...
});
```

The React Router also needs a `basename`:
```tsx
<BrowserRouter basename="/lunacycle">
```

## Route State Storage

Registered routes need to persist so that Caddy can regenerate its Caddyfile after restarts or redeployments. Two options:

**Option A: Database table (recommended)**

Store routes in Conductor's database alongside capability data:

```sql
CREATE TABLE web_routes (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id),
  type TEXT NOT NULL CHECK(type IN ('static', 'reverse_proxy')),
  path TEXT NOT NULL UNIQUE,
  target_host TEXT,
  target_port INTEGER,
  websocket BOOLEAN DEFAULT FALSE,
  content_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

This keeps route state in the same place as all other Conductor state, queryable and consistent.

**Option B: Caddy JSON file**

Store routes in a JSON file on the Caddy host. Simpler but disconnected from Conductor's database.

**Recommendation: Option A.** Routes are Conductor-managed state and belong in the database.

## What This Does NOT Change

- **Capability schema for providers** -- `public_web` capability data stays the same
- **Well-known capability registry** -- No changes to `well-known.ts`
- **How other capabilities work** -- Route registration is specific to `public_web`
- **Existing capability flow direction** -- Consumer modules push to capabilities (not pull)

## Implementation Plan

### Phase 1: Capability Functions for public_web
1. Add `register_route()` and `upload_static_assets()` capability functions to the Caddy module
2. Add `unregister_routes()` for module removal
3. Create `web_routes` database table and Drizzle schema
4. Add route validation logic (slug format, path uniqueness, required fields)

### Phase 2: Caddyfile Regeneration
5. Implement Caddyfile template generation from registered routes
6. Sort routes by path specificity (longest first)
7. Support WebSocket transport configuration for reverse_proxy routes
8. Caddy reload after route changes

### Phase 3: Lunacycle Module
9. Create `conductor/modules/lunacycle/manifest.yml`
10. Create build script
11. Create Ansible playbook (app server deployment, data directory, systemd service)
12. Create `on_install` hook (route registration + asset upload)
13. Create `on_uninstall` hook (route cleanup)
14. Update lunacycle app for subpath serving (`base: '/lunacycle/'`)

### Phase 4: Testing
15. Unit tests for route validation (slug format, path conflicts, required fields)
16. Unit tests for Caddyfile generation from routes
17. Integration test: import module, run on_install, verify routes in DB and Caddyfile
18. E2E test: deploy lunacycle, verify static + API + WebSocket routing works

## Open Questions

1. **Route path ownership**: Should we prevent two modules from claiming overlapping paths (e.g., module A claims `/app` and module B claims `/app/dashboard`)? Strict prefix uniqueness is safest but may be limiting. Current design uses exact path uniqueness only.

2. **Asset cache headers**: Vite produces hashed filenames, so browser caching works naturally. Should Caddy add cache headers for static routes? This could be a per-route option later.

3. **Redeploy asset upload**: When lunacycle is redeployed with new assets, `upload_static_assets()` does a clean replacement (delete old, copy new). Caddy serves static files from disk on each request, so no reload is needed for file changes -- only for route changes.

## Critical Files

**New files:**
- `conductor/modules/lunacycle/manifest.yml`
- `conductor/modules/lunacycle/scripts/build.sh`
- `conductor/modules/lunacycle/scripts/setup-web.ts`
- `conductor/modules/lunacycle/scripts/teardown-web.ts`
- `conductor/modules/lunacycle/ansible/playbook.yml.tpl`
- `conductor/modules/lunacycle/ansible/roles/lunacycle/tasks/main.yml.tpl`
- `conductor/modules/lunacycle/ansible/roles/lunacycle/templates/lunacycle.service.j2`
- `conductor/modules/caddy/scripts/capability-functions.ts` (register_route, upload_static_assets)

**Modified files:**
- `conductor/backend/src/db/schema.ts` -- Add `web_routes` table
- `conductor/modules/caddy/manifest.yml` -- Declare capability functions
- `conductor/modules/caddy/ansible/roles/caddy/templates/Caddyfile.j2` -- Dynamic route generation

**Reference files:**
- `conductor/backend/src/capabilities/well-known.ts` -- public_web definition
- `conductor/backend/src/manifest/schema.ts` -- Capability requirement schema
- `~/hobby/lunacycle/package.json` -- Lunacycle build configuration
- `~/hobby/lunacycle/vite.config.ts` -- Needs `base` path update
