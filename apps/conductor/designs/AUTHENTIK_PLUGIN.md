# Authentik Identity Provider Module

## Context

The reference implementation (`reference_implementation/`) includes a complete Authentik deployment:
- Terraform provisioning of an LXC container (VMID 2105, VLAN 20, 2 CPU/2GB RAM/20GB+10GB disk)
- Ansible role installing Docker, deploying Authentik via Docker Compose (server, worker, PostgreSQL, Redis, LDAP outpost)
- Terraform-managed user/group administration and custom branding via the Authentik API
- Manual initial admin setup via the web UI at `/if/flow/initial-setup/`

This module needs to be converted into a Conductor module that:
1. Deploys Authentik as a full infrastructure module in the `app` zone
2. Provides the `idp` capability so other modules (grafana, etc.) can request OIDC clients
3. Fully automates initial setup including admin user/password creation via Playwright (no manual web UI step)
4. Is validated end-to-end in the e2e test environment

## User's Vision

- Authentik deployed to `app` zone via `conductor module deploy authentik`
- Initial admin account created automatically (username + password from secrets)
- IDP capability available for future modules to consume (OIDC client creation, user/group management)
- Caddy reverse proxy routes `auth.<domain>` to the Authentik server
- E2E test proves the full flow works in the simulated network

## Reference Implementation Inventory

### Infrastructure (Terraform)
- **authentik.tf**: LXC container with nesting=true (Docker support), 10GB data mountpoint at `/var/lib/authentik`
- **authentik-users.tf**: User/group management via `goauthentik/authentik` Terraform provider — deferred (email support comes later)
- **authentik-branding.tf**: Custom branding for auth and admin subdomains — deferred

### Configuration (Ansible)
- **Role: authentik** — installs Docker, creates directories, deploys Docker Compose with 5 services:
  - PostgreSQL 15-alpine (database)
  - Redis Alpine (cache/sessions)
  - Authentik Server (HTTP on port 9000, HTTPS on 9443)
  - Authentik Worker (background tasks, Docker socket access)
  - LDAP Outpost (ports 3389/6636)
- **Systemd service**: `docker compose up -d` / `down` wrapper
- **Health check script**: Verifies Docker containers, PostgreSQL, Redis, web server, LDAP

### Secrets Required
| Secret | Generation | Purpose |
|---|---|---|
| `authentik_secret_key` | `openssl rand -base64 50` | Session/token encryption |
| `authentik_postgres_password` | `openssl rand -base64 32` | PostgreSQL auth |
| `authentik_bootstrap_token` | `openssl rand -base64 32` | LDAP outpost bootstrap & API access |
| `admin_password` | User-provided | Initial admin account password |

All secrets except `admin_password` will be auto-generated via the new `generate` field on secret declarations.

### Manual Steps in Reference Implementation
1. Access `/if/flow/initial-setup/` to create admin account
2. ~~Configure LDAP provider via admin UI~~ — deferred
3. ~~Create mail application and LDAP outpost~~ — deferred
4. ~~Create ldap-bind service account~~ — deferred
5. Generate API token for Terraform provider

**Step 1 is the critical automation target.** Steps 2-4 are deferred to future capability functions. Step 5 is unnecessary — the bootstrap token serves as the API token.

## Design Decisions

### 1. Module Category: Full Infrastructure

Authentik deploys to a new LXC container via Terraform + Ansible, like caddy and homebridge. It lives in the `app` zone.

```yaml
resources:
  machine:
    cpu: 2
    memory: 2048
    disk: 20
    storage: datacenter
    zone: app
  terraform:
    - main.tf.tpl
    - variables.tf.tpl
    - outputs.tf.tpl
  ansible:
    - playbook.yml.tpl
```

The 10GB additional mountpoint for `/var/lib/authentik` (database + redis persistence) will be specified in the Terraform template.

### 2. Initial Admin Setup via Playwright

The reference implementation requires manual web UI access to `/if/flow/initial-setup/`. We will automate this with a `container_created` or `on_install` hook using Playwright.

**Flow:**
1. Ansible deploys Docker Compose and waits for health check (port 9000 responding)
2. `on_install` hook uses Playwright to:
   - Navigate to `http://<container_ip>:9000/if/flow/initial-setup/`
   - Fill in admin email, username, and password from secrets
   - Submit the form
   - Verify redirect to admin dashboard
3. Hook returns `api_token` output (generated via bootstrap token or extracted after setup)

**Why Playwright instead of API:**
- The initial setup flow is web-only — there is no API endpoint for first-run admin creation
- The bootstrap token (`AUTHENTIK_BOOTSTRAP_TOKEN`) can be used for API access after initial setup, but the initial admin user must be created through the UI flow or the bootstrap token's implicit admin user
- Actually: with `AUTHENTIK_BOOTSTRAP_TOKEN` set, Authentik creates a default `akadmin` user. We can use the bootstrap token as an API token directly to configure the admin password via API. **This is the preferred approach** — skip Playwright for initial setup entirely.

**Playwright reference:** `conductor/modules/archive/namecheap-api/scripts/namecheap-browser.ts` for fallback implementation.

**Revised approach:**
1. Set `AUTHENTIK_BOOTSTRAP_TOKEN` in `.env` (already done by Ansible)
2. After Authentik starts, use the bootstrap token to call the API:
   - `GET /api/v3/core/users/?username=akadmin` to find the default admin user
   - `PATCH /api/v3/core/users/{id}/` to set desired email and name
   - `POST /api/v3/core/users/{id}/set_password/` to set desired password
3. If the bootstrap token approach doesn't support password setting, fall back to Playwright

**Playwright as fallback** — keep the Playwright-based hook as a backup path, since Authentik's bootstrap behavior may vary by version. The hook should try API first, Playwright second.

### 3. Capability: `idp` v1.0.0

Authentik provides the `idp` capability with these functions:

```yaml
provides:
  capabilities:
    - name: idp
      version: 1.0.0
      data:
        auth_url: "https://auth.${system:primary_domain}"
        api_url: "http://$self:container_ip:9000"
      functions:
        - create_oidc_client
        - revoke_oidc_client
```

**Initial scope** — only OIDC client management. Future functions (create_email_account, LDAP management, group management) can be added as consumers need them.

The capability function hook (`scripts/idp-functions.ts`) will use the Authentik REST API (`/api/v3/`) with the bootstrap token for authentication.

### 4. Integration with Caddy (public_web capability)

Authentik requires a reverse proxy for HTTPS access. The `on_install` hook will:
1. Call `public_web.register_route` to set up `auth.<domain>` → `http://<authentik_ip>:9000`
2. Call `dns_registrar.register_host` to create the DNS A record (via caddy's existing pattern)

```yaml
requires:
  capabilities:
    - name: public_web
      version: 2.0.0
    - name: dns_registrar
      version: 2.0.0
    - name: firewall
      version: 1.0.0
```

### 5. Secrets Auto-Generation

Three of the four secrets (`authentik_secret_key`, `authentik_postgres_password`, `authentik_bootstrap_token`) are random strings that can be auto-generated during module configuration. Only `admin_password` needs user input.

The manifest should mark the three auto-generatable secrets with a `generate` field:

```yaml
secrets:
  declares:
    - name: authentik_secret_key
      type: secret
      required: true
      description: "Session encryption key"
      generate: { method: random, length: 50, encoding: base64 }
    - name: authentik_postgres_password
      type: secret
      required: true
      description: "PostgreSQL password"
      generate: { method: random, length: 32, encoding: base64 }
    - name: authentik_bootstrap_token
      type: secret
      required: true
      description: "Bootstrap API token for initial setup and LDAP outpost"
      generate: { method: random, length: 32, encoding: base64 }
    - name: admin_password
      type: secret
      required: true
      description: "Password for the akadmin account"
```

> **Note:** The `generate` field on secrets is a new feature that needs to be implemented as part of this work.

### 6. Docker Nesting Requirement

Authentik runs Docker inside an LXC container, which requires `nesting=true` (and `keyctl=true` for some distributions). The Terraform template must enable this:

```hcl
features {
  nesting = true
  keyctl   = true
}
```

This is different from caddy/homebridge which don't need Docker. The manifest should declare this requirement so Conductor's infrastructure selection knows to provision accordingly.

## Implementation Plan

### Phase 1: Module Scaffold and Infrastructure

**Files to create:**
- `conductor/modules/authentik/manifest.yml`
- `conductor/modules/authentik/terraform/main.tf.tpl`
- `conductor/modules/authentik/terraform/variables.tf.tpl`
- `conductor/modules/authentik/terraform/outputs.tf.tpl`
- `conductor/modules/authentik/ansible/playbook.yml.tpl`
- `conductor/modules/authentik/ansible/roles/authentik/tasks/main.yml`
- `conductor/modules/authentik/ansible/roles/authentik/templates/docker-compose.yml.j2`
- `conductor/modules/authentik/ansible/roles/authentik/templates/env.j2`
- `conductor/modules/authentik/ansible/roles/authentik/templates/authentik.service.j2`
- `conductor/modules/authentik/ansible/roles/authentik/handlers/main.yml`
- `conductor/modules/authentik/ansible/roles/authentik/files/authentik-health-check.sh`

**Conversion from reference implementation:**
- `reference_implementation/terraform/authentik.tf` → `terraform/main.tf.tpl` (replace hardcoded values with `$self:` and `$system:` variables)
- `reference_implementation/ansible/roles/authentik/` → `ansible/roles/authentik/` (replace inventory variables with Conductor template variables in playbook.yml.tpl; keep Jinja2 templates as-is for Ansible to resolve)
- Hardcoded VMID, IP, VLAN, gateway → Conductor IPAM and zone config

**Key Terraform changes:**
- Add 10GB mountpoint for `/var/lib/authentik` (persistent Docker volumes)
- Enable nesting + keyctl features for Docker-in-LXC
- Use `$self:container_ip`, `$self:vmid`, `$self:target_node` instead of hardcoded values

**Key Ansible changes:**
- Playbook vars come from Conductor variable resolution, not inventory host_vars
- Secrets (postgres password, secret key, bootstrap token) injected via Ansible vault file generated by Conductor
- Docker Compose template and .env template remain largely unchanged

### Phase 2: Lifecycle Hooks

**scripts/validate-config.ts** — Pre-deployment validation
- Verify the container service or earmarked machine is available in `app` zone
- No external API to validate (unlike namecheap/greenwave), so this may be minimal

**scripts/setup-admin.ts** — on_install hook
1. Wait for Authentik API to be ready (`http://<ip>:9000/api/v3/admin/version/`)
2. Use bootstrap token to authenticate
3. Find akadmin user via `GET /api/v3/core/users/?username=akadmin`
4. Set admin password via `POST /api/v3/core/users/{id}/set_password/`
5. Update admin email/name if configured
6. If API approach fails, fall back to Playwright against `http://<ip>:9000/if/flow/initial-setup/`
7. Register reverse proxy route with caddy (via public_web capability)
8. Register DNS A record (via dns_registrar capability)
9. Return `{ api_url, auth_url }` as outputs

**scripts/health-check.ts** — Health verification
1. Check Authentik API responds: `GET http://<ip>:9000/api/v3/admin/version/`
2. Check PostgreSQL via Docker: `docker exec ... pg_isready`
3. Check Redis via Docker: `docker exec ... redis-cli ping`
4. Check LDAP outpost if configured: TCP connect to port 3389
5. Return structured checks array

**scripts/idp-functions.ts** — Capability function provider
- `create_oidc_client({ client_name, redirect_uris })` → Creates OAuth2 provider + application in Authentik, returns `{ client_id, client_secret }`
- `revoke_oidc_client({ client_id })` → Deletes the OAuth2 provider and application

**scripts/teardown.ts** — on_uninstall hook
- Unregister routes from caddy (via public_web.unregister_routes)
- Clean up DNS record if applicable

### Phase 3: Capability Loader Integration

**Files to modify:**
- `conductor/backend/src/hooks/capability-loader.ts` — Add `idp` to the capability module map, pointing to `scripts/idp-functions.ts`

**IDP capability interface:**
```typescript
interface IdpCapability {
  create_oidc_client(params: {
    client_name: string;
    redirect_uris: string[];
  }): Promise<{
    client_id: string;
    client_secret: string;
    provider_id: number;
  }>;

  revoke_oidc_client(params: {
    client_id: string;
  }): Promise<void>;
}
```

### Phase 4: E2E Testing

**Test file:** `conductor/e2e/tests/authentik-deploy.test.ts`

**Test topology:**
- Requires: internal, dmz, app networks
- Machines: fw-main (firewall), fw-isp (router), caddy (dmz), authentik (app)
- Modules: iptables, greenwave, namecheap, caddy, authentik

**Test flow:**
1. Set up network with app zone machine for authentik
2. Import and deploy prerequisite modules (iptables, greenwave, namecheap, caddy)
3. Import authentik module
4. Configure secrets (admin_password; auto-generate the rest)
5. Deploy authentik
6. Verify:
   - Authentik API responds on container IP port 9000
   - Admin login works with configured credentials
   - Caddy reverse proxy routes `auth.<domain>` correctly
   - DNS resolves `auth.<domain>` to public IP
   - HTTPS works end-to-end from simulated internet (via Pebble ACME)
   - IDP capability is registered and callable
7. Optional: Create an OIDC client via capability function and verify it exists

**Infrastructure additions:**
- The e2e `app` network (10.0.20.0/24) already exists
- May need to ensure the app zone machine has enough resources for Docker + Authentik stack
- Authentik takes 30-60 seconds to fully start (PostgreSQL, migrations, worker) — health check polling needs appropriate timeouts

### Phase 5: Deferred Work (Not in Initial Scope)

These items from the reference implementation are intentionally deferred:

1. **User/group management via Terraform** (authentik-users.tf) — This is post-initial-setup configuration. Can be implemented as additional capability functions later.
2. **Custom branding** (authentik-branding.tf) — Nice-to-have, not required for MVP.
3. **LDAP outpost configuration** — The Docker Compose includes the LDAP outpost container, but configuring it as a provider/application is a post-setup step. Can be a capability function.
4. **Authentik Terraform provider integration** — The reference implementation planned but did not complete this. Conductor's hook-based approach (API calls in TypeScript) is more appropriate than running a second Terraform apply.

## Testing Strategy

### Unit Tests
- Manifest validation (import succeeds)
- Variable resolution with app zone config

### Integration Tests
- Module import/configure/generate cycle
- Template rendering produces valid Terraform and Ansible

### E2E Tests
- Full deployment with admin setup verification
- Reverse proxy and DNS integration with caddy
- Health check passes

## Critical Files

### New Files
| File | Purpose |
|---|---|
| `conductor/modules/authentik/manifest.yml` | Module declaration |
| `conductor/modules/authentik/terraform/*.tf.tpl` | Infrastructure templates |
| `conductor/modules/authentik/ansible/` | Docker Compose deployment role |
| `conductor/modules/authentik/scripts/setup-admin.ts` | Initial admin setup (on_install) |
| `conductor/modules/authentik/scripts/health-check.ts` | Health verification |
| `conductor/modules/authentik/scripts/idp-functions.ts` | IDP capability provider |
| `conductor/modules/authentik/scripts/teardown.ts` | Cleanup (on_uninstall) |
| `conductor/e2e/tests/authentik-deploy.test.ts` | E2E test |

### Modified Files
| File | Change |
|---|---|
| `conductor/backend/src/hooks/capability-loader.ts` | Add `idp` capability mapping |

### Reference Files
| File | Why |
|---|---|
| `reference_implementation/terraform/authentik.tf` | Source for Terraform template |
| `reference_implementation/ansible/roles/authentik/` | Source for Ansible role |
| `conductor/modules/caddy/` | Pattern for full infrastructure module |
| `conductor/modules/caddy/scripts/setup-network.ts` | Pattern for on_install with capabilities |
| `conductor/modules/caddy/scripts/public-web-functions.ts` | Pattern for capability provider |

## Resolved Decisions

1. **Secret auto-generation** — Implement the `generate` field on secret declarations. Do not use validate_config hook as a workaround.
2. **Bootstrap token as API token** — Use the bootstrap token for API access. Verify during implementation; Playwright fallback if needed.
3. **Authentik version pinning** — Pin to 2024.2.2 as a manifest variable with a default.
4. **LDAP outpost** — Include container in Docker Compose but defer LDAP provider/application wiring to a future capability function.
5. **E2E container resources** — Make e2e containers larger for authentik. May need to add container size specification capability to the e2e framework.