# Celilo Design Documents

This directory contains all design and specification documents for the Celilo project.

## Product Documentation

### [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md)
Original product requirements document (PRD) defining the vision, goals, and requirements for Celilo's module system.

## Technical Design Documents

### [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) ✅ Complete
**Status**: Reviewed and approved (updated for Bun API proxying and module packaging)

Complete technical design for the module lifecycle system, covering:
- Module file structure and manifest format
- Database schema and system architecture
- **Module packaging and distribution** (`.netapp` format, build/import/audit commands) 🆕
- State machine (IMPORTED → VALIDATED → CONFIGURED → GENERATING → DEPLOYING → INSTALLED)
- Variable resolution framework (`$capability:`, `$secret:`, `$self:`, `$system:`)
- Cross-module function calls and capability system (Celilo/Bun proxies module APIs)
- Two-stage template processing (Celilo variables → Ansible variables)
- Lifecycle management and cleanup (`on_uninstall` hooks)
- Complete walkthrough with Grafana example

**Recent Updates**:
- Added Section 2.5: Module Packaging and Distribution (Phase 0 Part 2.5)
- Celilo (Bun) handles API proxying for module APIs, not Caddy

### [TECHNICAL_DESIGN_SECURITY_MODEL.md](./TECHNICAL_DESIGN_SECURITY_MODEL.md) ✅ Complete
**Status**: Reviewed and approved (updated with module integrity verification)

Security architecture covering:
- Module isolation & sandboxing (systemd services on management server)
- **Module integrity verification** (package signing, runtime auditing) 🆕
- Authentication & authorization (admin/admin bootstrap → OIDC via Authentik)
- Secrets management (AES-256-GCM encryption, master key in `/etc/celilo/master.key`)
- Network security (VLAN architecture, firewall rules)
- Audit logging (SQLite table, 90-day retention)
- Security defaults (random secrets, no default passwords)

**Key Decisions**:
- Module API services run as systemd services (containerization deferred)
- Bootstrap with admin/admin, then switch to OIDC when Authentik is installed
- Master key stored in `/etc/celilo/master.key` (also used for HMAC signing)
- Firewall: ACCEPT initially, DENY ALL + explicit rules later
- Single admin role (complex RBAC deferred)

**Recent Updates**:
- Added Section 1 (subsection): Module Integrity Verification (Phase 0 Part 2.5)
- HMAC-SHA256 package signing with master key
- Runtime auditing with `celilo module audit`

### [TECHNICAL_DESIGN_BOOTSTRAP.md](./TECHNICAL_DESIGN_BOOTSTRAP.md) 🚧 Draft
**Status**: Not yet reviewed

Bootstrap and initial setup ("Phase 0"), covering:
- Three bootstrap approaches (Ansible playbook, bootstrap container, wizard)
- Prerequisites validation (Proxmox connection, resources)
- Network configuration (VLAN creation, firewall rules)
- Management server LXC creation
- Software installation (Docker, Bun, Terraform, Ansible, Celilo)
- Security setup (TLS cert, SSH lockdown, admin password)
- Error handling and recovery

### [TECHNICAL_DESIGN_ERROR_HANDLING.md](./TECHNICAL_DESIGN_ERROR_HANDLING.md) 🚧 Draft
**Status**: Not yet reviewed

Error handling and recovery strategies, covering:
- State machine error states (VALIDATION_FAILED, DEPLOYMENT_FAILED, etc.)
- Terraform failure handling (partial applies, state corruption)
- Ansible failure handling (task failures, connection issues)
- Health check failures and retry logic
- Cross-module function call failures
- Rollback vs cleanup strategies
- Manual intervention tools (SSH access, log viewing)
- Error messages and user communication

### [CONTAINER_SERVICES.md](./CONTAINER_SERVICES.md) 🚧 Draft
**Status**: Not yet reviewed

Infrastructure abstraction and machine pool management, covering:
- Container services (Proxmox, Digital Ocean, AWS, GCP, Azure)
- Machine pool (bring-your-own-hardware)
- Infrastructure selection algorithm (prefer container services, fall back to machines)
- CLI commands (`service add`, `machine add`, resource management)
- Breaking change: `resources.vm` → `resources.machine` in manifests
- Terraform generation for multiple providers
- Migration path from hardcoded Proxmox to pluggable services

**Key Decisions**:
- Container services are optional and explicitly configured (no assumptions)
- Container services checked first (default network policy - easier to provision/maintain)
- Machine pool as fallback for when no container services configured
- Digital Ocean support via Terraform provider exclusively
- Phase 1 removes Proxmox assumption from `system init`
- Machines support multiple modules (resource tracking)

### [TECHNICAL_DESIGN_UI_FRONTEND.md](./TECHNICAL_DESIGN_UI_FRONTEND.md) ✅ Complete
**Status**: Reviewed and approved

Frontend architecture covering:
- Technology stack (React 18, tRPC, Vite, Tailwind CSS, Shadcn UI, Jotai)
- Module UI integration via Module Federation
- Real-time updates with WebSocket subscriptions
- State management (TanStack Query for server state, Jotai for shared UI state, React state for local)
- Component architecture and design system
- Build and deployment (Bun serves frontend and proxies module APIs)

**Key Decisions**:
- Bun handles all API proxying (not Caddy) for easier development and testing
- Jotai for shared client-side state management
- Dark mode support included
- No offline support, mobile optimization, or internationalization
- Desktop-first, English-only

### [ANSIBLE_DEPENDENCIES.md](./ANSIBLE_DEPENDENCIES.md) ✅ Complete
**Status**: Phase 0 implementation approved

Ansible collection dependency management covering:
- Module manifest declaration of Ansible collection requirements
- Automatic generation of `requirements.yml` during module generation
- Version constraint resolution and conflict detection
- Three-phase implementation roadmap (manual → smart resolution → execution environments)
- Testing strategy and migration path

**Key Decisions**:
- Phase 0: Manual dependency management with generated `requirements.yml`
- Use permissive version ranges (`>=X.Y.Z`) to avoid conflicts
- Defer auto-install and smart merging to Phase 2
- Generate per-module requirements and README documentation
- Collections installed to global Ansible path (no per-module isolation)

**Recent Additions** (2026-03-07):
- Phase 0 implementation: manifest schema, generation, documentation
- Phase 2 design: smart merging, conflict detection, unified requirements
- Phase 3 exploration: execution environments and container isolation

### [../v2/API_COMMUNICATION.md](../v2/API_COMMUNICATION.md) ✅ Implemented
**Remote CLI-over-SSH API** — drive celilo on the management server from a client
over SSH (`celilo --remote`) with a typed, streamed NDJSON protocol, per-operation
authz (per-key sshd forced command → principal → grants), and mid-run interviews.
Replaces the "ssh in and run the binary, screen-scrape stdout" pattern. Note: this
supersedes the tRPC `/api/functions/` proxy sketched in older docs — tRPC was never
built; the operator API is SSH-based.

## Developer Guides

### [MODULE_DEVELOPMENT_GUIDE.md](./MODULE_DEVELOPMENT_GUIDE.md) 🚧 Draft
**Status**: Not yet reviewed

Comprehensive guide for module developers, covering:
- Quick start with minimal "hello-world" module
- Complete manifest reference
- Variable system (how to declare and use variables)
- Capability system (providing and requiring capabilities)
- Function calls (exposing and calling cross-module functions)
- User configuration and secrets
- Health checks
- UI development with Module Federation
- Testing strategies
- Best practices and common patterns
- Troubleshooting guide

## Phase 0 Implementation Documents

### [PHASE0_IMPLEMENTATION_PLAN.md](PHASE0_IMPLEMENTATION_PLAN.md) ✅ Complete
Overall Phase 0 plan with 5-module progression:
- Part 1: Core infrastructure (2 weeks)
- Part 2: Homebridge module (1 week) ✅ Complete
- Part 3: DNS External module (1 week) ✅ Complete
- Part 4: Caddy module (2 weeks) ✅ Complete (with scope changes)
- Part 5: DNS Internal module (planned)
- Part 6: Firewall module (planned)

### [PHASE0_PART4_IMPLEMENTATION_PLAN.md](PHASE0_PART4_IMPLEMENTATION_PLAN.md) ⚠️ Deferred
**Status**: Original plan deferred to Phase 1

Original comprehensive plan for zero-configuration module installation with:
- Well-known capabilities registry
- IPAM system
- Zone-based networking
- Cross-module function calls
- Auto-derivation

**Actual Part 4 implementation** focused on foundational improvements instead.
See [POST_PHASE0_P4_RETROSPECTIVE.md](POST_PHASE0_P4_RETROSPECTIVE.md) for analysis.

### [POST_PHASE0_P4_RETROSPECTIVE.md](POST_PHASE0_P4_RETROSPECTIVE.md) ✅ Complete
**Status**: Retrospective analysis

Comprehensive retrospective covering:
- What we learned (implementation plans are aspirational, user feedback is critical)
- Emergent designs (command clarity, template syntax, naming conventions, testing strategy)
- Surprises (zero-config was premature, Go deprecation, path handling issues)
- Persistent problems (path handling, integration test complexity, documentation debt)
- Project health assessment (healthy and on track)
- Documentation audit recommendations

### Design Review Documents

- [POST_PHASE0_PART2_DESIGN_REVIEW.md](POST_PHASE0_PART2_DESIGN_REVIEW.md) - Part 2 review
- [POST_PHASE0_PART3_DESIGN_REVIEW.md](POST_PHASE0_PART3_DESIGN_REVIEW.md) - Part 3 review
- [POST_PHASE0_PART3_FIXES_SUMMARY.md](POST_PHASE0_PART3_FIXES_SUMMARY.md) - Part 3 fixes
- [POST_PHASE0_PART3_TASKS.md](POST_PHASE0_PART3_TASKS.md) - Part 3 task tracking
- [POST_PHASE0_PART3_VALIDATION_ISSUES.md](POST_PHASE0_PART3_VALIDATION_ISSUES.md) - Part 3 validation

## Phase 1 Planning Documents

### [PHASE1_FEATURES.md](PHASE1_FEATURES.md) 📝 Planning
**Status**: Planning (Phase 0 completion required)

Zero-configuration features deferred from Phase 0 Part 4:
- Well-known capabilities registry
- IPAM system (automatic VMID/IP allocation)
- Zone-based network configuration
- Cross-module function calls
- Module-recommended defaults
- Auto-derivation of inventory variables

**Goal**: Achieve `celilo module import caddy` with zero manual configuration.

## Archive

### Phase 0 Part 4 Implementation Notes

The [archive/phase0_part4/](./archive/phase0_part4/) directory contains completed implementation notes from Part 4:
- BUILD_ARTIFACTS_COMPLETE.md - Build artifacts system completion
- BUILD_ARTIFACTS_IMPLEMENTATION.md - Build artifacts implementation notes
- PACKAGE_COMMAND_REFACTOR.md - Command clarity improvements
- TEMPLATE_SYNTAX_ENHANCEMENT.md - Braced variable syntax
- IDENTIFIER_NAMING_AUDIT.md - Kebab-case standardization
- DRIZZLE_WHERE_CLAUSE_FIX.md - Drizzle ORM query fixes

These documents capture decisions made during Part 4 and are archived for reference.

### Historical Documents

The [archive/](./archive/) directory contains historical documents that have been superseded:

- **DSL_SPECIFICATION_v1.md** - Early DSL design (superseded by module lifecycle doc)
- **DSL_SPECIFICATION_v2.md** - Refined DSL design (superseded by module lifecycle doc)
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
2. **Observability & Monitoring** (MEDIUM) - Will be handled by Prometheus/LGTM and Wazuh modules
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
