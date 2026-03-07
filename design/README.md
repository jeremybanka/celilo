# Conductor Design Documents

This directory contains all design and specification documents for the Conductor project.

## Product Documentation

### [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md)
Original product requirements document (PRD) defining the vision, goals, and requirements for Conductor's plugin system.

## Technical Design Documents

### [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) ✅ Complete
**Status**: Reviewed and approved (updated for Bun API proxying and plugin packaging)

Complete technical design for the plugin lifecycle system, covering:
- Plugin file structure and manifest format
- Database schema and system architecture
- **Plugin packaging and distribution** (`.netapp` format, build/import/audit commands) 🆕
- State machine (IMPORTED → VALIDATED → CONFIGURED → GENERATING → DEPLOYING → INSTALLED)
- Variable resolution framework (`$capability:`, `$secret:`, `$self:`, `$system:`)
- Cross-plugin function calls and capability system (Conductor/Bun proxies plugin APIs)
- Two-stage template processing (Conductor variables → Ansible variables)
- Lifecycle management and cleanup (`on_uninstall` hooks)
- Complete walkthrough with Grafana example

**Recent Updates**:
- Added Section 2.5: Plugin Packaging and Distribution (Phase 0 Part 2.5)
- Conductor (Bun) handles API proxying for plugin APIs, not Caddy

### [TECHNICAL_DESIGN_SECURITY_MODEL.md](./TECHNICAL_DESIGN_SECURITY_MODEL.md) ✅ Complete
**Status**: Reviewed and approved (updated with plugin integrity verification)

Security architecture covering:
- Plugin isolation & sandboxing (systemd services on management server)
- **Plugin integrity verification** (package signing, runtime auditing) 🆕
- Authentication & authorization (admin/admin bootstrap → OIDC via Authentik)
- Secrets management (AES-256-GCM encryption, master key in `/etc/conductor/master.key`)
- Network security (VLAN architecture, firewall rules)
- Audit logging (SQLite table, 90-day retention)
- Security defaults (random secrets, no default passwords)

**Key Decisions**:
- Plugin API services run as systemd services (containerization deferred)
- Bootstrap with admin/admin, then switch to OIDC when Authentik is installed
- Master key stored in `/etc/conductor/master.key` (also used for HMAC signing)
- Firewall: ACCEPT initially, DENY ALL + explicit rules later
- Single admin role (complex RBAC deferred)

**Recent Updates**:
- Added Section 1 (subsection): Plugin Integrity Verification (Phase 0 Part 2.5)
- HMAC-SHA256 package signing with master key
- Runtime auditing with `conductor plugin audit`

### [TECHNICAL_DESIGN_BOOTSTRAP.md](./TECHNICAL_DESIGN_BOOTSTRAP.md) 🚧 Draft
**Status**: Not yet reviewed

Bootstrap and initial setup ("Phase 0"), covering:
- Three bootstrap approaches (Ansible playbook, bootstrap container, wizard)
- Prerequisites validation (Proxmox connection, resources)
- Network configuration (VLAN creation, firewall rules)
- Management server LXC creation
- Software installation (Docker, Bun, Terraform, Ansible, Conductor)
- Security setup (TLS cert, SSH lockdown, admin password)
- Error handling and recovery

### [TECHNICAL_DESIGN_ERROR_HANDLING.md](./TECHNICAL_DESIGN_ERROR_HANDLING.md) 🚧 Draft
**Status**: Not yet reviewed

Error handling and recovery strategies, covering:
- State machine error states (VALIDATION_FAILED, DEPLOYMENT_FAILED, etc.)
- Terraform failure handling (partial applies, state corruption)
- Ansible failure handling (task failures, connection issues)
- Health check failures and retry logic
- Cross-plugin function call failures
- Rollback vs cleanup strategies
- Manual intervention tools (SSH access, log viewing)
- Error messages and user communication

### [TECHNICAL_DESIGN_UI_FRONTEND.md](./TECHNICAL_DESIGN_UI_FRONTEND.md) ✅ Complete
**Status**: Reviewed and approved

Frontend architecture covering:
- Technology stack (React 18, tRPC, Vite, Tailwind CSS, Shadcn UI, Jotai)
- Plugin UI integration via Module Federation
- Real-time updates with WebSocket subscriptions
- State management (TanStack Query for server state, Jotai for shared UI state, React state for local)
- Component architecture and design system
- Build and deployment (Bun serves frontend and proxies plugin APIs)

**Key Decisions**:
- Bun handles all API proxying (not Caddy) for easier development and testing
- Jotai for shared client-side state management
- Dark mode support included
- No offline support, mobile optimization, or internationalization
- Desktop-first, English-only

### [ANSIBLE_DEPENDENCIES.md](./ANSIBLE_DEPENDENCIES.md) ✅ Complete
**Status**: Phase 0 implementation approved

Ansible collection dependency management covering:
- Plugin manifest declaration of Ansible collection requirements
- Automatic generation of `requirements.yml` during plugin generation
- Version constraint resolution and conflict detection
- Three-phase implementation roadmap (manual → smart resolution → execution environments)
- Testing strategy and migration path

**Key Decisions**:
- Phase 0: Manual dependency management with generated `requirements.yml`
- Use permissive version ranges (`>=X.Y.Z`) to avoid conflicts
- Defer auto-install and smart merging to Phase 2
- Generate per-plugin requirements and README documentation
- Collections installed to global Ansible path (no per-plugin isolation)

**Recent Additions** (2026-03-07):
- Phase 0 implementation: manifest schema, generation, documentation
- Phase 2 design: smart merging, conflict detection, unified requirements
- Phase 3 exploration: execution environments and container isolation

## Developer Guides

### [PLUGIN_DEVELOPMENT_GUIDE.md](./PLUGIN_DEVELOPMENT_GUIDE.md) 🚧 Draft
**Status**: Not yet reviewed

Comprehensive guide for plugin developers, covering:
- Quick start with minimal "hello-world" plugin
- Complete manifest reference
- Variable system (how to declare and use variables)
- Capability system (providing and requiring capabilities)
- Function calls (exposing and calling cross-plugin functions)
- User configuration and secrets
- Health checks
- UI development with Module Federation
- Testing strategies
- Best practices and common patterns
- Troubleshooting guide

## Archive

The [archive/](./archive/) directory contains historical documents that have been superseded:

- **DSL_SPECIFICATION_v1.md** - Early DSL design (superseded by plugin lifecycle doc)
- **DSL_SPECIFICATION_v2.md** - Refined DSL design (superseded by plugin lifecycle doc)
- **PRD_COMMENTS_RESPONSE.md** - Response to initial PRD feedback (historical)
- **PRD_COMMENTS_RESPONSE_2.md** - Response to second round of PRD feedback (historical)

These are kept for reference but are no longer active design documents.

## Document Status Legend

- ✅ **Complete**: Reviewed, approved, ready for implementation
- 🚧 **Draft**: In progress, may have open questions or incomplete sections
- 📝 **Planning**: High-level outline, needs detailed design work
- 🗄️ **Archived**: Historical document, superseded by newer designs

## Deferred Topics

The following topics were identified but deferred for later:

1. **Networking Architecture** (HIGH) - Detailed VLAN design, traffic flows, firewall rules
2. **Observability & Monitoring** (MEDIUM) - Will be handled by Prometheus/LGTM and Wazuh plugins
3. **Backup & Disaster Recovery** (MEDIUM) - Not a priority yet
4. **Upgrade & Migration** (LOWER) - Important but can be designed later

## Contributing

When creating new design documents:

1. Use the `TECHNICAL_DESIGN_` prefix for technical designs
2. Start with a status section indicating draft/complete
3. Include "Related Documents" section linking to relevant designs
4. Add open questions section for unresolved design decisions
5. Update this README with a summary

## Design Review Process

1. Author creates draft document with 🚧 status
2. Document reviewed in conversations, comments added inline
3. Open questions resolved
4. When approved, status changed to ✅ and ready for implementation
5. If superseded, moved to archive/ with explanation
