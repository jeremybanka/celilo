# Authentik Module - Implementation Plan

**Design doc:** `conductor/backend/designs/AUTHENTIK_PLUGIN.md`

## Phase 0: Secret Auto-Generation Feature

**Status:** Complete

Before the module can auto-generate secrets, we need the `generate` field on secret declarations.

### Tasks

- [x] Add `generate` field to secret schema in manifest validation (`src/manifest/schema.ts`)
  - Fields: `method: 'random'`, `length: number`, `encoding: 'base64' | 'hex'`
- [x] Pass `generate` field through `MissingVariable` from `deploy-validation.ts`
- [x] Update `interviewForMissingSecrets` in `config-interview.ts` to auto-generate when manifest has `generate` field
- [ ] Unit test: manifest with `generate` field parses correctly
- [ ] Integration test: deploy auto-generates secrets and stores them encrypted

### Key Files
- `conductor/backend/src/manifest/schema.ts`
- `conductor/backend/src/services/deploy-validation.ts`
- `conductor/backend/src/services/config-interview.ts`

---

## Phase 1: Module Scaffold and Manifest

**Status:** Complete

### Tasks

- [x] Create `conductor/modules/authentik/manifest.yml`
  - id: authentik, zone: app, version: 2024.2.2 (pinned)
  - requires: public_web, dns_registrar, firewall
  - provides: idp v1.0.0 with create_oidc_client, revoke_oidc_client
  - resources: 2 CPU, 2048 MB, 20 GB + 10 GB mount, nesting=true
  - secrets: authentik_secret_key (generate), authentik_postgres_password (generate), authentik_bootstrap_token (generate), admin_password (user-provided)
- [ ] Verify manifest imports successfully: `conductor module import conductor/modules/authentik`

### Key Files
- `conductor/modules/authentik/manifest.yml`

---

## Phase 2: Terraform Templates

**Status:** Complete

Convert `reference_implementation/terraform/authentik.tf` to Conductor templates.

### Tasks

- [ ] Create `terraform/main.tf.tpl`
  - LXC container with `$self:vmid`, `$self:container_ip`, `$self:target_node`, `$self:hostname`
  - Network: `$system:network.app.vlan`, `$system:network.app.gateway`, `$system:network.bridge`
  - Features: `nesting=true`, `keyctl=true` for Docker-in-LXC
  - Additional 10GB mountpoint at `/var/lib/authentik`
  - Proxmox provider config from `$system:` variables
- [ ] Create `terraform/variables.tf.tpl` — Proxmox credentials as sensitive variables
- [ ] Create `terraform/outputs.tf.tpl` — container_id, container_ip
- [ ] Verify template renders with `conductor module generate authentik`

### Reference
- `reference_implementation/terraform/authentik.tf` — source
- `conductor/modules/caddy/terraform/main.tf.tpl` — pattern

---

## Phase 3: Ansible Role

**Status:** Complete

Convert `reference_implementation/ansible/roles/authentik/` to Conductor templates.

### Tasks

- [ ] Create `ansible/playbook.yml.tpl` — entry point with Conductor `$self:` vars
- [ ] Create `ansible/roles/authentik/tasks/main.yml` — install Docker, create dirs, deploy configs, start service, health wait
  - Adapt from reference_implementation; keep Docker install + compose deploy + health check logic
  - Remove LDAP provider/application setup (deferred)
- [ ] Create `ansible/roles/authentik/templates/docker-compose.yml.j2`
  - 5 services: postgresql, redis, server, worker, ldap-outpost
  - Version pinned via `{{ authentik_version }}` variable
  - LDAP outpost container included but not configured as provider
- [ ] Create `ansible/roles/authentik/templates/env.j2` — secrets from Ansible vault
- [ ] Create `ansible/roles/authentik/templates/authentik.service.j2` — systemd unit
- [ ] Create `ansible/roles/authentik/handlers/main.yml` — restart/start/stop
- [ ] Create `ansible/roles/authentik/files/authentik-health-check.sh` — operational health check script

### Reference
- `reference_implementation/ansible/roles/authentik/` — source
- `conductor/modules/caddy/ansible/` — pattern

---

## Phase 4: Lifecycle Hooks

**Status:** Complete

### Tasks

- [ ] Create `scripts/setup-admin.ts` — on_install hook
  1. Wait for Authentik API readiness (`/api/v3/admin/version/`)
  2. Use bootstrap token to find akadmin user
  3. Set admin password via API (`/api/v3/core/users/{id}/set_password/`)
  4. Playwright fallback if API approach fails (reference: `archive/namecheap-api/scripts/namecheap-browser.ts`)
  5. Register reverse proxy route via public_web capability
  6. Register DNS A record via dns_registrar capability
  7. Expose port 9000 via firewall capability
- [ ] Create `scripts/health-check.ts` — health_check hook
  1. Authentik API responds (`/api/v3/admin/version/`)
  2. Docker containers running (PostgreSQL, Redis, server)
  3. Return structured pass/fail checks
- [ ] Create `scripts/idp-functions.ts` — capability function provider
  - `create_oidc_client({ client_name, redirect_uris })` — creates OAuth2 provider + application via Authentik API
  - `revoke_oidc_client({ client_id })` — deletes provider + application
- [ ] Create `scripts/teardown.ts` — on_uninstall hook
  - Unregister routes from caddy via public_web.unregister_routes

### Reference
- `conductor/modules/caddy/scripts/setup-network.ts` — on_install pattern
- `conductor/modules/caddy/scripts/public-web-functions.ts` — capability provider pattern
- `conductor/modules/archive/namecheap-api/scripts/namecheap-browser.ts` — Playwright pattern

---

## Phase 5: Capability Loader Integration

**Status:** Complete

### Tasks

- [ ] Add `idp` entry to capability module map in `src/hooks/capability-loader.ts`
  - Point to `scripts/idp-functions.ts`
  - Factory receives `{ config, secrets }` and returns `{ create_oidc_client, revoke_oidc_client }`
- [ ] Unit test: capability loader resolves idp capability

### Key Files
- `conductor/backend/src/hooks/capability-loader.ts`

---

## Phase 6: Integration Tests

**Status:** Complete

### Tasks

- [ ] Add authentik test values to `test-fixtures/test-values.yml`
- [ ] Integration test: import authentik module succeeds
- [ ] Integration test: generate produces valid Terraform and Ansible
- [ ] Verify `bun test` and `bun run test:integration` pass

---

## Phase 7: E2E Test

**Status:** Complete (test written, not yet run — requires Docker environment)

### Tasks

- [ ] Create `conductor/e2e/tests/authentik-deploy.test.ts`
  - Network: internal + dmz + app zones
  - Deploy prerequisite modules (iptables, greenwave, namecheap, caddy)
  - Deploy authentik to app zone
  - Verify Authentik API responds on container
  - Verify admin login works
  - Verify caddy reverse proxy routes auth.<domain>
  - Verify DNS resolution
  - Verify HTTPS end-to-end from simulated internet
  - Optional: create OIDC client via idp capability function
- [ ] May need to add e2e container size specification for authentik (heavier than typical modules)
- [ ] Verify `cd conductor/e2e && bun run vitest run` passes

### Reference
- `conductor/e2e/tests/caddy-deploy.test.ts` — deployment test pattern
- `conductor/e2e/tests/lunacycle-deploy.test.ts` — multi-module test pattern

---

## Validation Checklist

Before marking complete:

- [ ] `bun test` — all unit tests pass
- [ ] `bun run test:integration` — all integration tests pass
- [ ] `bunx biome check src/` — zero linting errors
- [ ] `bunx tsc --noEmit` — zero type errors
- [ ] `bun run test:completion` — completion coverage passes
- [ ] `cd conductor/e2e && bun run vitest run` — e2e tests pass
- [ ] Module imports, configures, and generates without errors
- [ ] Design doc updated with any implementation deviations
