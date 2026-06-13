# Celilo Glossary

Project-specific terminology for the Celilo home lab orchestration system.

## Core Concepts

**Celilo**
: The orchestration system that manages modules, infrastructure deployment, and configuration. Runs on the management server and provides a web UI and API.

**Module**
: Self-contained unit that provides functionality to Celilo. Consists of Terraform/Ansible code, a manifest, optional API services, and optional UI components. Examples: `authentik`, `dns-external`, `grafana`.

**Capability**
: Service interface that modules provide and consume. Defines a contract for functionality (e.g., `dns_external`, `idp`, `web`). Multiple modules can provide the same capability, and modules declare their capability dependencies in their manifest.

**Management Server**
: Physical or virtual server that runs Celilo, module API services, and orchestrates deployments to other infrastructure. Resides in the Home network with routes to all VLANs.

**Timer Event**
: A `timer.tick.<interval>` event the standing event-bus dispatcher emits on a fixed menu of intervals (`5m`, `15m`, `1h`, `1d`). Only emitted when a subscriber's pattern matches (no junk events) and the interval has elapsed since the last emission; missed ticks are never backfilled. Modules consume them through ordinary manifest `subscriptions:` — e.g. namecheap's `refresh_registrations` hook subscribes to `timer.tick.15m` to re-assert its DDNS records. See `apps/celilo/designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md`.

## Module System

**Module Manifest**
: YAML file (`manifest.yml`) defining module metadata, requirements, capabilities provided, variables, and lifecycle hooks. Required for every module.

**Capability Provider**
: Module that implements and registers a capability. Example: `authentik` provides the `idp` capability.

**Capability Consumer**
: Module that declares a dependency on a capability in its manifest. Example: `grafana` requires the `idp` capability.

**Capability Function**
: Cross-module communication mechanism. Modules expose capability-specific functions via their API service that other modules can call. Example: Grafana calling Authentik's `create_oidc_client` function through the `idp` capability.

**Module API Service**
: systemd service running on the management server that exposes a module's functions via tRPC. Celilo proxies requests to these services under `/api/functions/<capability>/*`.

**Variable Resolution**
: Template system for injecting configuration values into module code. Variables are prefixed by source:
- `$capability:<provider>.<path>` - Data from capability provider
- `$secret:<name>` - Encrypted secret (namespaced per module)
- `$self:<path>` - Module's own configuration or Terraform outputs
- `$system:<path>` - System-wide values (management server IP, domain, etc.)

## Module Lifecycle

**State Machine**
: Module lifecycle states that track deployment progress:
- `IMPORTED` - Module code added to system
- `VALIDATED` - Manifest and code passed validation
- `CONFIGURED` - User provided required configuration
- `GENERATING` - Terraform/Ansible templates being generated
- `DEPLOYING` - Infrastructure being created
- `INSTALLED` - Module fully deployed and healthy
- `ERROR` - Deployment failed
- `UNINSTALLING` - Being removed

**Module Import**
: Process of adding module code to Celilo (via local directory, Git URL, or tarball).

**Module Validation**
: Checking that manifest is valid, dependencies are available, and Terraform/Ansible code is correct.

**Template Processing**
: Two-stage process: (1) Celilo resolves variables in templates, (2) Ansible/Terraform process the rendered code.

**Lifecycle Hooks**
: Scripts that run at specific points in module lifecycle:
- `on_install` - After successful deployment
- `on_uninstall` - Before removal
- `health_check` - Periodic validation

**Build Script**
: Optional script that compiles module artifacts (e.g., building Caddy with custom modules). Runs on management server during GENERATING state.

## Infrastructure

**VLAN (Virtual LAN)**
: Network segment for isolating services by security level:
- **Home** (192.168.0.0/24) - Home devices, management access
- **DMZ** (10.0.10.0/24) - Public-facing services (external DNS)
- **App** (10.0.20.0/24) - Internal applications (Grafana, etc.)
- **Secure** (10.0.30.0/24) - Sensitive services (Authentik IDP)

**Bootstrap**
: Initial setup process that creates the management server, installs Celilo, and prepares the system for module deployment. "Phase 0" of the system.

**Proxmox**
: Virtualization platform that hosts LXC containers for module deployments.

**LXC Container**
: Lightweight virtualization used for most module deployments. Managed by Proxmox.

## Security

**Master Key**
: Encryption key stored in `/etc/celilo/master.key` used to encrypt/decrypt module secrets. Generated during bootstrap.

**Secret Namespacing**
: Secrets are automatically scoped per module. When `grafana` references `$secret:db_password`, it gets grafana's password, not authentik's.

**Bearer Token Authentication**
: Internal authentication mechanism where Celilo adds an `Authorization: Bearer <token>` header when proxying to module API services. Verifies requests originated from Celilo.

**OIDC (OpenID Connect)**
: Authentication protocol used after bootstrap. Celilo switches from admin/admin to OIDC authentication once Authentik IDP is installed.

## Data Storage

**SQLite Database**
: Primary data store for Celilo. Located at `/data/celilo/celilo.db`. Contains:
- Modules, configurations, capabilities
- Secrets (encrypted)
- Audit logs
- System state

**Module Directory**
: `/data/modules/<module_id>/` - Storage for module files, generated templates, and runtime data.

**Terraform State**
: Stored per-module at `/data/modules/<module_id>/terraform/terraform.tfstate`. Managed by Celilo.

**Complex Variable Types**
: Arrays and objects (in addition to primitives like string, number, boolean) that can be configured for modules. Stored in the `value_json` column of the `module_configs` table. Examples: `zone_records` (array of DNS record objects), `ssl_certificates` (nested objects). Complex types flow through the configuration system into Ansible variables for runtime resolution.

**JSON Schema**
: Industry-standard format for describing and validating JSON data structures. Used in Celilo for module configuration schemas (`schema/user_config.json`). Provides validation, documentation, and enables future IDE autocomplete capabilities. Module authors define schemas to validate complex variable types.

**Zod**
: TypeScript-first schema validation library. Used in Celilo for application code validation (environment variables, tRPC endpoints, internal APIs). Provides type-safe validation with automatic TypeScript type inference. Complements JSON Schema by handling application-level validation while JSON Schema handles module configuration validation.

## UI/Frontend

**Module Federation**
: Webpack/Vite feature that allows modules to provide UI components dynamically loaded into Celilo's frontend.

**Module UI**
: Optional React components provided by a module, loaded at `/modules/<module_id>/ui`.

**Jotai**
: Atomic state management library used for shared client-side state (sidebar, theme, filters).

**tRPC**
: Type-safe RPC framework providing end-to-end type safety between Celilo backend and frontend.

## Operations

**Health Check**
: Periodic validation that a module's services are running correctly. Can be HTTP endpoint check, process check, or custom script.

**Rollback**
: Reverting to previous module state after failed update. Not all operations are rollback-safe.

**Cleanup**
: Removing failed deployment artifacts. Terraform destroys created resources; partial state may require manual cleanup.

**Dry Run**
: Validation mode that shows what would happen without actually deploying. Available for Terraform and Ansible operations.
