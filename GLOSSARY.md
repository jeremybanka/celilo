# Conductor Glossary

Project-specific terminology for the Conductor home lab orchestration system.

## Core Concepts

**Conductor**
: The orchestration system that manages plugins, infrastructure deployment, and configuration. Runs on the management server and provides a web UI and API.

**Plugin**
: Self-contained unit that provides functionality to Conductor. Consists of Terraform/Ansible code, a manifest, optional API services, and optional UI components. Examples: `authentik`, `dns-external`, `grafana`.

**Capability**
: Service interface that plugins provide and consume. Defines a contract for functionality (e.g., `dns_external`, `idp`, `web`). Multiple plugins can provide the same capability, and plugins declare their capability dependencies in their manifest.

**Management Server**
: Physical or virtual server that runs Conductor, plugin API services, and orchestrates deployments to other infrastructure. Resides in the Home network with routes to all VLANs.

## Plugin System

**Plugin Manifest**
: YAML file (`manifest.yml`) defining plugin metadata, requirements, capabilities provided, variables, and lifecycle hooks. Required for every plugin.

**Capability Provider**
: Plugin that implements and registers a capability. Example: `authentik` provides the `idp` capability.

**Capability Consumer**
: Plugin that declares a dependency on a capability in its manifest. Example: `grafana` requires the `idp` capability.

**Capability Function**
: Cross-plugin communication mechanism. Plugins expose capability-specific functions via their API service that other plugins can call. Example: Grafana calling Authentik's `create_oidc_client` function through the `idp` capability.

**Plugin API Service**
: systemd service running on the management server that exposes a plugin's functions via tRPC. Conductor proxies requests to these services under `/api/functions/<capability>/*`.

**Variable Resolution**
: Template system for injecting configuration values into plugin code. Variables are prefixed by source:
- `$capability:<provider>.<path>` - Data from capability provider
- `$secret:<name>` - Encrypted secret (namespaced per plugin)
- `$self:<path>` - Plugin's own configuration or Terraform outputs
- `$system:<path>` - System-wide values (management server IP, domain, etc.)

## Plugin Lifecycle

**State Machine**
: Plugin lifecycle states that track deployment progress:
- `IMPORTED` - Plugin code added to system
- `VALIDATED` - Manifest and code passed validation
- `CONFIGURED` - User provided required configuration
- `GENERATING` - Terraform/Ansible templates being generated
- `DEPLOYING` - Infrastructure being created
- `INSTALLED` - Plugin fully deployed and healthy
- `ERROR` - Deployment failed
- `UNINSTALLING` - Being removed

**Plugin Import**
: Process of adding plugin code to Conductor (via local directory, Git URL, or tarball).

**Plugin Validation**
: Checking that manifest is valid, dependencies are available, and Terraform/Ansible code is correct.

**Template Processing**
: Two-stage process: (1) Conductor resolves variables in templates, (2) Ansible/Terraform process the rendered code.

**Lifecycle Hooks**
: Scripts that run at specific points in plugin lifecycle:
- `on_install` - After successful deployment
- `on_uninstall` - Before removal
- `health_check` - Periodic validation

**Build Script**
: Optional script that compiles plugin artifacts (e.g., building Caddy with custom plugins). Runs on management server during GENERATING state.

## Infrastructure

**VLAN (Virtual LAN)**
: Network segment for isolating services by security level:
- **Home** (192.168.0.0/24) - Home devices, management access
- **DMZ** (10.0.10.0/24) - Public-facing services (external DNS)
- **App** (10.0.20.0/24) - Internal applications (Grafana, etc.)
- **Secure** (10.0.30.0/24) - Sensitive services (Authentik IDP)

**Bootstrap**
: Initial setup process that creates the management server, installs Conductor, and prepares the system for plugin deployment. "Phase 0" of the system.

**Proxmox**
: Virtualization platform that hosts LXC containers for plugin deployments.

**LXC Container**
: Lightweight virtualization used for most plugin deployments. Managed by Proxmox.

## Security

**Master Key**
: Encryption key stored in `/etc/conductor/master.key` used to encrypt/decrypt plugin secrets. Generated during bootstrap.

**Secret Namespacing**
: Secrets are automatically scoped per plugin. When `grafana` references `$secret:db_password`, it gets grafana's password, not authentik's.

**Bearer Token Authentication**
: Internal authentication mechanism where Conductor adds an `Authorization: Bearer <token>` header when proxying to plugin API services. Verifies requests originated from Conductor.

**OIDC (OpenID Connect)**
: Authentication protocol used after bootstrap. Conductor switches from admin/admin to OIDC authentication once Authentik IDP is installed.

## Data Storage

**SQLite Database**
: Primary data store for Conductor. Located at `/data/conductor/conductor.db`. Contains:
- Plugins, configurations, capabilities
- Secrets (encrypted)
- Audit logs
- System state

**Plugin Directory**
: `/data/plugins/<plugin_id>/` - Storage for plugin files, generated templates, and runtime data.

**Terraform State**
: Stored per-plugin at `/data/plugins/<plugin_id>/terraform/terraform.tfstate`. Managed by Conductor.

**Complex Variable Types**
: Arrays and objects (in addition to primitives like string, number, boolean) that can be configured for plugins. Stored in the `value_json` column of the `plugin_configs` table. Examples: `zone_records` (array of DNS record objects), `ssl_certificates` (nested objects). Complex types flow through the configuration system into Ansible variables for runtime resolution.

**JSON Schema**
: Industry-standard format for describing and validating JSON data structures. Used in Conductor for plugin configuration schemas (`schema/user_config.json`). Provides validation, documentation, and enables future IDE autocomplete capabilities. Plugin authors define schemas to validate complex variable types.

**Zod**
: TypeScript-first schema validation library. Used in Conductor for application code validation (environment variables, tRPC endpoints, internal APIs). Provides type-safe validation with automatic TypeScript type inference. Complements JSON Schema by handling application-level validation while JSON Schema handles plugin configuration validation.

## UI/Frontend

**Module Federation**
: Webpack/Vite feature that allows plugins to provide UI components dynamically loaded into Conductor's frontend.

**Plugin UI**
: Optional React components provided by a plugin, loaded at `/plugins/<plugin_id>/ui`.

**Jotai**
: Atomic state management library used for shared client-side state (sidebar, theme, filters).

**tRPC**
: Type-safe RPC framework providing end-to-end type safety between Conductor backend and frontend.

## Operations

**Health Check**
: Periodic validation that a plugin's services are running correctly. Can be HTTP endpoint check, process check, or custom script.

**Rollback**
: Reverting to previous plugin state after failed update. Not all operations are rollback-safe.

**Cleanup**
: Removing failed deployment artifacts. Terraform destroys created resources; partial state may require manual cleanup.

**Dry Run**
: Validation mode that shows what would happen without actually deploying. Available for Terraform and Ansible operations.
