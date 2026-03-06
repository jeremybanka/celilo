# Product Requirements Document: HomeLab Plugin System

**Document Version:** 1.0
**Date:** 2026-03-03
**Status:** Concept / Ideation Phase

---

## Executive Summary

The HomeLab Plugin System is an open-source platform for managing self-hosted infrastructure through a standardized, extensible plugin architecture. It enables home lab operators to bootstrap a complete infrastructure from a single Proxmox server, then extend functionality by installing curated plugins from a public marketplace.

Unlike existing solutions (Kubernetes, Docker Compose, existing self-hosting platforms), this system focuses on **infrastructure-first** home labs with proper network segmentation, identity management, and service-to-service configuration capabilities. Plugins can declare dependencies, automatically configure firewall rules, register DNS entries, create IDP accounts, and configure reverse proxies as part of their installation process.

**Key Differentiation:** Treating home lab infrastructure (firewall, networking, auth, web proxy) as first-class configurable resources, not just container orchestration.

---

## Problem Statement

### Current Pain Points

1. **High Barrier to Entry**: Setting up a properly architected home lab requires expertise in networking, security, containerization, IaC tools, and numerous service-specific configurations.

2. **Manual Integration Burden**: Each new service requires manual:
   - Firewall rule creation
   - DNS configuration
   - Reverse proxy setup
   - IDP account/group creation
   - Secret management
   - Certificate acquisition

3. **No Standardization**: Every home lab is a snowflake. Sharing configurations or "recipes" is difficult because everyone's setup is different.

4. **Lack of Discoverability**: Users don't know what services are available or how to integrate them safely.

5. **Configuration Drift**: Manual changes lead to undocumented state, making systems fragile and un-reproducible.

6. **Security Concerns**: Users often take shortcuts (skip VLANs, disable firewalls, use HTTP) because proper configuration is too complex.

### Current Solutions and Gaps

| Solution | Strengths | Gaps |
|----------|-----------|------|
| **Kubernetes** | Mature orchestration, operator pattern | Too heavy, container-only, doesn't handle networking infrastructure, steep learning curve |
| **Docker Compose** | Simple, widely used | No dependency resolution, no cross-service config, no infrastructure management |
| **Cloudron/YunoHost** | User-friendly app stores | Container-only, limited networking flexibility, closed ecosystem |
| **Ansible Galaxy** | Role sharing, powerful automation | No dependency resolution, no marketplace, no UI, requires expertise |
| **Proxmox + Manual** | Full control, flexible | Completely manual, no standardization, expert-only |

<!-- COMMENT: Under the hood, this project could use kubernetes or any of these services, as long as they are able to be fully orchestrated by this system. Therefore, for example, perhaps it would make sense to employ k3s as a core system that this is built upon. We are currently building on top of proxmox/terraform/ansible but I would certainly be willing to pivot to something else. Nix, for example, is attractive -->

<!-- COMMENT: One thing I worry about, if we're going to switch to something other than terraform/ansible is the plugin-configuration work: For example, if a person adds Wazuh to their home-lab and that system wants to install agents on every single LXC (or container) in your home-lab, I'm not sure how that would work with any other system? Curious to get your thoughts on this. -->

**Gap:** No solution exists for infrastructure-first home lab management with plugin-based extensibility and automatic cross-service configuration.

---

## Goals and Non-Goals

### Goals

1. **Dramatically Lower Barrier to Entry**: Non-technical users can set up a production-grade home lab with proper network segmentation in < 2 hours.

2. **Infrastructure as First-Class Resources**: Firewalls, VLANs, DNS, reverse proxies, and IDP are configurable resources, not afterthoughts.

3. **Declarative Plugin System**: Plugins declare dependencies and required configurations; the system handles orchestration.

4. **Marketplace with Trust Signals**: Public plugin registry with downloads, ratings, digital signatures, and rich documentation.

5. **Zero Manual Configuration**: Installing a plugin automatically configures all dependent services (firewall, DNS, proxy, IDP, etc.).

6. **Reproducible Infrastructure**: Export/import configuration to recreate entire lab on new hardware.

### Non-Goals

1. **Not** competing with enterprise Kubernetes or cloud platforms
2. **Not** trying to support every possible configuration (opinionated about standard architecture)

<!-- This is a big one. I'm trying to figure out what the "minimum" standard network would be. Clearly we need proxmox. Do we also need an opnsense firewall? Do we need a VPS to handle DDNS and LetsEncrypt traffic? Obviously, the bigger this standard network spec is, the fewer things we have to account for in testing, but the higher the barrier-to-entry for someone trying this for the first time. I'm somewhat inclined to make the MVP of this project require a fairly large baseline network and then release new features later which permit a smaller starting system -->

3. **Not** a container runtime replacement (can use Proxmox LXC, VMs, or delegate to Docker/Podman)
4. **Not** supporting non-standard network architectures initially (must follow 4-VLAN model)
5. **Not** providing the services themselves (plugins wrap existing open-source tools)

<!-- COMMENT: Actually, users should be able to "provide services themselves". Part of the idea here is that perhaps you want to deploy your own app on this infrastructure which leverages the IDP for authentication and Prometheus LGTM for logging and tracing and the email system for sending alerts to users, etc. Users should be able to build their own plugins so they can easily deploy their own apps to this environment -->

---

## User Personas

### 1. **Alex - The Enthusiast Beginner**
- **Background**: Software developer, wants to learn infrastructure, has basic Linux knowledge
- **Goals**: Set up home services (media server, smart home, VPN) without spending weeks learning networking
- **Pain Points**: Gets stuck on firewall rules, certificate configuration, scared of security mistakes
- **Needs**: Step-by-step guidance, sane defaults, confidence that setup is secure

<!-- COMMENT: This person also wants to host their own application without paying Vercel or CloudFlare or Amazon's hosting fees. They have a more DIY attitude toward setting up their own environment -->

### 2. **Jordan - The Privacy-Conscious Power User**
- **Background**: Experienced Linux user, wants to de-Google their life, run email/cloud/chat
- **Goals**: Full stack of self-hosted services with proper security and zero cloud dependencies
- **Pain Points**: Integration between services is tedious, keeping everything updated is a chore
- **Needs**: Quick service deployment, automatic integration, easy updates

<!-- COMMENT: Great persona. Yes. -->

### 3. **Morgan - The Plugin Developer**
- **Background**: DevOps engineer, wants to contribute a plugin for a service they use
- **Goals**: Package their service so others can easily deploy it
- **Pain Points**: Testing against different configurations is hard, documentation is scattered
- **Needs**: Clear plugin API, testing framework, good documentation, easy publishing process

<!-- COMMENT: Great persona. Yes. -->

### 4. **Sam - The Home Lab Educator**
- **Background**: Teaches networking/security, wants students to learn on real infrastructure
- **Goals**: Students can quickly spin up labs, experiment safely, tear down and rebuild
- **Pain Points**: Cloud labs are expensive, manual setup takes too long, students break things
- **Needs**: Fast provisioning, cost-effective (local hardware), easy reset

<!-- COMMENT: Great persona. Yes. -->

---

## Use Cases

### UC-1: Initial Bootstrap
**Actor**: Alex (Beginner)
**Preconditions**: Has Proxmox server installed, basic network connectivity
**Flow**:
1. Alex accesses the bootstrap web UI (served from USB stick or minimal PXE boot)

<!-- COMMENT: On what machine? I think I am envisioning requiring a "management server" similar to what this project is using as "beso". This will be a separate Ubuntu 24.0 server which is going to install all the main software that this project is using. This will result in setting up a minimal application server and a web UI as well as all the binaries needed for ansible, terraform, etc (assuming that's the path we want to go) -->

2. Enters Proxmox API credentials and IP address
3. System validates connectivity
4. Alex chooses domain name (e.g., `homelab.local` or real domain)

<!-- COMMENT: I would say: "Alex goes through the startup wizard" or some such, where adding the domain name is one configuration entry. Maybe also confirming/updating the IP addresses of each VLAN. -->

5. System deploys core services (firewall VM, Authentik, Caddy) to Proxmox

<!-- COMMENT: Interesting. Are we thinking that the firewall could be a VM? -->

6. System configures 4-VLAN architecture (Home, DMZ, App, Secure)
7. System generates admin credentials and presents web UI
8. **Result**: Fully functional base system in ~30 minutes

### UC-2: Installing a Service with Dependencies
**Actor**: Jordan (Power User)
**Preconditions**: Core system is running
**Flow**:
1. Jordan searches marketplace for "email"
2. Finds "Postfix/Dovecot Email Stack" plugin (1000+ downloads, 4.5 stars)
3. Clicks "Install"
4. System checks dependencies (requires: firewall, IDP, DNS)

<!-- COMMENT: Also requires VPS and Mailjet account probably -->

5. System shows preview of changes:
   - Create `mail` VM in DMZ zone
   - Add firewall rules: SMTP (25), SMTPS (465, 587), IMAPS (993)
   - Register DNS: `mail.homelab.local`
   - Create IDP service account for LDAP auth
6. Jordan approves
7. System orchestrates Terraform + Ansible to deploy
8. **Result**: Fully configured email server in ~10 minutes

<!-- COMMENT: Note that this plugin will also then provide a new web administrative interface for administering email accounts, similar to what we are doing in `ansible/scripts/mail-manager.py`. A difficult and interesting piece of this project will be figuring out how we allow plugins to add functionality to "Connector's" (if that's what we call this thing) web UI for these kinds of administrative tasks -->

### UC-3: Plugin Requests Configuration from Other Service
**Actor**: System (automated)
**Preconditions**: Jordan is installing "Mattermost" chat plugin
**Flow**:
1. Mattermost plugin declares dependencies: `requires: [email, idp, web]`
2. During installation, plugin's config DSL states:
   ```yaml
   firewall:
     - allow: smtp_outbound to email_service
   dns:
     - register: chat.homelab.local
   web:
     - reverse_proxy: chat.homelab.local -> 192.168.30.100:8065
   idp:
     - create_oauth_client: mattermost
     - create_group: chat_admins
   email:
     - smtp_relay: true
   ```

<!-- COMMENT: This is a good first draft, but we will need to probably create an entire DSL around this, as you have alluded to a bit here. I am wondering if we might take inspiration from github actions on this perhaps? What are some other inspirations we might draw from? -->

3. System translates these to provider-specific configurations

<!-- COMMENT: We're going to need a technical design document for "how does something like a web reverse-proxy plugin accept configuration instructions from another plugin such as mattermost and translate that into Ansible configs?" (assuming we're staying with Ansible) It seems to me that Conductor is going to need to generate ansible configs dynamically based on what plugins are currently installed, what the exact environment is, and what variables are configured in the system. -->


4. Updates firewall rules (OPNsense API)
5. Updates Caddy reverse proxy
6. Creates Authentik OAuth application
7. Configures Postfix relay permissions
8. **Result**: Mattermost is fully integrated with zero manual configuration

### UC-4: Plugin Developer Workflow
**Actor**: Morgan (Developer)
**Preconditions**: Has local dev environment with test lab

<!-- COMMENT: another precondition is that Morgan has an account on the publishing website in good standing -->

**Flow**:
1. Morgan clones plugin template repository
2. Defines plugin manifest (`plugin.yaml`):
   ```yaml
   name: miniflux
   version: 1.0.0
   dependencies: [idp, web, database]
   resources:
     vm: {vcpus: 2, memory: 2GB, disk: 20GB, zone: app}
   configurations:
     web:
       - proxy: /rss -> :8080
     idp:
       - oauth_client: true
   secrets: [db_password, admin_password]
   ```

<!-- COMMENT: Great example. To iterate on this, we need to refine exactly how a plugin is going to take this data and translate it into actionable ansible and terraform configs -->

3. Writes Ansible playbook for service deployment
4. Runs `homelab-cli plugin test --config test-lab.yaml`
5. System spins up test lab, installs plugin, runs integration tests
6. Morgan runs `homelab-cli plugin publish --sign`
7. Plugin is uploaded to registry, digitally signed
8. **Result**: Plugin is available in marketplace

### UC-5: Handling Conflicts
**Actor**: Jordan (Power User)
**Preconditions**: Has Nginx Proxy Manager installed
**Flow**:
1. Jordan tries to install Caddy plugin
2. System detects conflict: Both provide `web` capability
3. System presents options:
   - Replace Nginx with Caddy (migrate config)
   - Keep Nginx (cancel install)
   - Advanced: Run both (manual port configuration required)
4. Jordan chooses "Replace"
5. System shows migration preview (5 existing reverse proxies will be migrated)
6. Jordan approves
7. System exports Nginx config, deploys Caddy, imports config, removes Nginx
8. **Result**: Seamless migration with zero downtime

<!-- COMMENT: great use-case -->

---

## Functional Requirements

### Core System

#### FR-1: Bootstrap Process
- **FR-1.1**: Web-based bootstrap UI accessible without existing infrastructure

<!-- COMMENT: Yes. I think we need to think of this a bit more as an "app" that runs on a mac or linux machine. This app is going to provide its own web UI but will also store all the config data, including secrets, will have a REST-based or rtpc-based API, will possibly have a sqlite database or file-based DB, and will likely be responsible for running terraform and ansible processes and not necessarily exposing any of that implementation-detail to the end user -->

- **FR-1.2**: Validate Proxmox connectivity and credentials
- **FR-1.3**: Deploy core services (firewall, IDP, web proxy) via Terraform/Ansible

<!-- COMMENT: This is great. I like the idea that the firewall can be a VM or it can be a physical machine and it's a relatively insignificant implementation detail which it is --> 

- **FR-1.4**: Configure 4-VLAN network architecture (Home, DMZ, App, Secure)
- **FR-1.5**: Generate and securely store initial admin credentials
- **FR-1.6**: Present main web UI upon completion


#### FR-2: Plugin Management
- **FR-2.1**: Search and browse plugin marketplace with filters (category, ratings, downloads)
<!-- COMMENT:  I'm not sure this is MVP. As long as we can create a plugin and use it, I think that's sufficient for now. Later we can build the marketplace -->
- **FR-2.2**: View plugin details (description, screenshots, dependencies, changelog, ratings)
<!-- COMMENT:  I'm not sure this is MVP. As long as we can create a plugin and use it, I think that's sufficient for now. Later we can build the marketplace -->
- **FR-2.3**: Install plugin with dependency resolution
- **FR-2.4**: Preview all changes before applying (firewall rules, DNS, VMs, etc.)
- **FR-2.5**: Rollback failed installations to previous state
- **FR-2.6**: Update installed plugins with version compatibility checks
- **FR-2.7**: Uninstall plugins and clean up configurations in dependent services
- **FR-2.8**: Export/import plugin configurations for backup/migration

#### FR-3: Plugin Capabilities System
- **FR-3.1**: Plugins declare "provides" (e.g., `provides: [email, smtp]`)
- **FR-3.2**: Plugins declare "requires" (e.g., `requires: [idp, web]`)
<!-- COMMENT: let's make sure to add versioning information, similar to a package.json file. We are probably also going to need a lockfile (e.g. package-lock.json) to ensure that builds are reproducible.  -->
- **FR-3.3**: Dependency resolution engine prevents installing plugins without dependencies
- **FR-3.4**: Capability conflict detection (e.g., two plugins provide `email`)
<!-- COMMENT: interesting to consider the notion of transitive dependencies. e.g. I want to install project X, project X depends on project Y, project Y depends on project Z, but there may be several possible options for project Z. So if, for example, project Z is "web", perhaps there is a caddy web-provider and an nginx web provider. Which one should you choose? Should the system just pick one for you or ask the user? Perhaps there is a setting in the system of whether to ask or not. If the users turns on "do not ask", then the system has to have a way of picking one. This won't be a problem any time soon, but we should be thinking about it -->
- **FR-3.5**: Plugin compatibility matrix (plugin versions vs. core system versions)

#### FR-4: Cross-Service Configuration
- **FR-4.1**: Plugins can request firewall rules via declarative config
- **FR-4.2**: Plugins can register DNS entries (internal and/or public)
- **FR-4.3**: Plugins can request reverse proxy configuration
- **FR-4.4**: Plugins can request IDP resources (OAuth clients, LDAP service accounts, user groups)
- **FR-4.5**: Plugins can request secrets to be generated/stored
- **FR-4.6**: All configuration requests are logged and reversible
<!-- COMMENT: This is an interesting requirement, and looking forward to seeing how it plays out. Might not be MVP -->
- **FR-4.7**: Configuration changes are applied transactionally (all or nothing)
<!-- COMMENT: This is an interesting requirement, and looking forward to seeing how it plays out. Might not be MVP-->

<!-- COMMENT: This is the crux of a technical design on this package format and DSL -->

#### FR-5: Secret Management
- **FR-5.1**: Secure secret storage (encrypted at rest, e.g., Ansible Vault or HashiCorp Vault)
- **FR-5.2**: Web UI for secret creation/editing with proper access controls
- **FR-5.3**: Plugins declare required secrets in manifest
- **FR-5.4**: Automatic secret generation where applicable (passwords, API keys)
- **FR-5.5**: Secret rotation workflows with notification to affected services

#### FR-6: Web UI
- **FR-6.1**: Dashboard showing installed plugins, system health, resource usage
- **FR-6.2**: Plugin marketplace browser
<!-- COMMENT: not MVP -->
- **FR-6.3**: Configuration management interface (IP ranges, domain names, core settings)
- **FR-6.4**: Secret management interface
- **FR-6.5**: Logs and audit trail viewer
- **FR-6.6**: Task/job queue viewer (Terraform/Ansible runs)
- **FR-6.7**: Network topology visualizer
<!-- COMMENT: Great idea. not MVP -->
- **FR-6.8**: User/group management (delegates to IDP but provides simplified UI)

#### FR-7: State Management
- **FR-7.1**: Maintain inventory of all deployed resources (VMs, containers, DNS, firewall rules)
- **FR-7.2**: Track which plugin owns which resources
- **FR-7.3**: Detect configuration drift (manual changes outside system)
<!-- COMMENT: not MVP -->
- **FR-7.4**: Reconciliation workflows to fix drift
<!-- COMMENT: not MVP -->
- **FR-7.5**: Export entire system state for backup/disaster recovery
<!-- COMMENT: not MVP -->

### Plugin Marketplace

#### FR-8: Plugin Registry
<!-- COMMENT: not MVP -->
- **FR-8.1**: Public web interface for browsing plugins (www.example.net/marketplace)
- **FR-8.2**: Plugin pages with rich descriptions, images, documentation links
- **FR-8.3**: Version history and changelogs
- **FR-8.4**: Download statistics, ratings, and reviews
- **FR-8.5**: Plugin categories and tags
- **FR-8.6**: Search with relevance ranking

#### FR-9: Plugin Publishing
<!-- COMMENT: not MVP -->
- **FR-9.1**: CLI tool for plugin developers to publish plugins
- **FR-9.2**: Digital signature requirement (GPG or similar)
- **FR-9.3**: Automated validation (manifest schema, required files)
- **FR-9.4**: Automated security scanning (vulnerability detection, malware scanning)
- **FR-9.5**: Plugin review queue (for initial publication)
- **FR-9.6**: Author profiles and reputation system

#### FR-10: Plugin Security
<!-- COMMENT: not MVP -->
- **FR-10.1**: All plugins must be digitally signed by verified authors
- **FR-10.2**: Signature verification during installation
- **FR-10.3**: Sandboxed plugin execution environment (limit API access)
- **FR-10.4**: Permission model (plugins request capabilities, user approves)
- **FR-10.5**: Security audit logs for all plugin actions
- **FR-10.6**: Community reporting mechanism for malicious plugins
- **FR-10.7**: Automatic revocation of compromised plugin signatures

### Plugin Development

#### FR-11: Plugin SDK
- **FR-11.1**: Plugin template repository with examples
- **FR-11.2**: Declarative manifest format (YAML/TOML)
- **FR-11.3**: Ansible playbook integration for deployment
- **FR-11.4**: Terraform module integration for infrastructure
- **FR-11.5**: Helper libraries for common tasks (request firewall rule, register DNS, etc.)
- **FR-11.6**: Comprehensive API documentation
- **FR-11.7**: Testing framework with mock environment

#### FR-12: Plugin Manifest Schema
```yaml
name: string
version: semver
description: string
author: string
homepage: url
repository: url

# Dependencies
requires:
  - capability: idp
    version: ">= 1.0"
  - capability: web
provides:
  # COMMENT: Perhaps these `provides` should also be versioned.
  - email
  - smtp

# Infrastructure
resources:
  vm:
    name: string
    vcpus: int
    memory: string (e.g., "4GB")
    disk: string
    zone: home | dmz | app | secure
  # OR
  # COMMENT: Don't have an opinion about this choice yet.
  #          This could *also* be a physical machine perhaps, and as long as the physical machine is set up with an ssh key, that's fine?
  #          hardware:
  #            ip_address: 192.168.0.10
  #            operating_system: ubuntu-jammy
  container:
    image: string
    resources: {...}

# Configuration requests
# COMMENT: Perhaps a good sanity-check here is to verify that the list of `configurations` here matches your dependencies? For example, you noted `idp` and `web` as dependencies but then have configuration settings for `firewall` and `dns` as well.
configurations:
  firewall:
    # COMMENT: TCP or UDP?
    # COMMENT: since you're mentioning `email_service`, that sounds like an additional dependency, correct?
    # COMMENT: perhaps this could be written more from the perspective of other plugins, like `allow: email.client_ports to email.server_ip`
    # COMMENT: what other prior art is there around short, concise DSL for firewall rules like this? Let's not reinvent the wheel.
    - allow: smtp_outbound to email_service port 587
    - allow: http_inbound from web zone port 8080
  dns:
    # COMMENT: Where do these verbs come from (e.g. `allow`, `register`, etc)? Does a provider publish what verbs they allow and what parameters like an mcp system? This syntax is very loosey-goosy. it seems to me that it should be quite a bit stricter.
    - register: service.domain.local -> 192.168.30.50
  web:
    - reverse_proxy: /path -> :8080
    - proxy: subdomain.domain.com -> :8080
  idp:
    - oauth_client: true
    - ldap_service_account: true
    - groups: [app_users, app_admins]

# Secrets needed
secrets:
  # COMMENT: Perhaps these secrets should be namespaced, like:
  #          - db.password
  #          - general.admin_password
  #          - idp.api_key
  - db_password
  - admin_password
  - api_key

# Installation hooks
install:
  playbook: install.yml
  vars: {...}

# Health checks
health:
  http: http://localhost:8080/health
  interval: 60s
# COMMENT: Very kubernetes-like. Interesting idea.
```

---

## Technical Architecture (High-Level)

### System Components

<!-- COMMENT: Cool. We're going to use trpc instead of FastAPI/Go unless there's a particularly good reason to use fastAPI/Go. I could be convinced. -->
<!-- COMMENT: for MVP, I think instead of a plugin marketplace browser, we could just upload a (signed?) package. What do you think? Would that be faster/easier to get off the ground? -->

```
┌─────────────────────────────────────────────────────────────┐
│                        Web UI (React)                        │
│  - Plugin Marketplace Browser                                │
│  - Configuration Manager                                     │
│  - Secret Manager                                            │
│  - Dashboard & Monitoring                                    │
└────────────────────────┬────────────────────────────────────┘
                         │
┌────────────────────────┴────────────────────────────────────┐
│                    API Server (FastAPI/Go)                   │
│  - Authentication (via Authentik)                            │
│  - Plugin Lifecycle Management                               │
│  - Dependency Resolution Engine                              │
│  - Configuration Request Handler                             │
│  - State Management                                          │
└────┬──────────┬──────────┬──────────┬──────────────────────┘
     │          │           │          │
     ▼          ▼           ▼          ▼
┌─────────┐ ┌────────┐ ┌────────┐ ┌─────────────────┐
│Terraform│ │ Ansible│ │Database│ │ Secret Store    │
│ Engine  │ │ Engine │ │(SQLite/│ │(Ansible Vault/  │
│         │ │        │ │Postgres│ │ HashiCorp Vault)│
└─────────┘ └────────┘ └────────┘ └─────────────────┘
     │          │
     └──────┬───┘
            ▼
    ┌──────────────┐
    │   Proxmox    │
    │   Cluster    │
    └──────────────┘
```

### Data Model

**Core Entities:**
- **Plugin**: Metadata, manifest, current version, installed state
- **Capability**: Abstract service type (e.g., `email`, `web`, `idp`)
- **Resource**: VMs, containers, DNS records, firewall rules
- **Configuration**: Key-value pairs, secrets, service-specific config
- **Dependency**: Plugin A requires Capability B
- **ConfigurationRequest**: Plugin X requests firewall rule from Plugin Y

**Relationships:**
- Plugin `provides` Capability (1:N)
- Plugin `requires` Capability (M:N)
- Plugin `owns` Resource (1:N)
- Resource `configured_by` ConfigurationRequest (M:N)

### Plugin Lifecycle

```
[Marketplace] → [Downloaded] → [Validated] → [Dependencies Checked]
                                                      ↓
[Installed] ← [Configured] ← [Resources Created] ← [Approved by User]
     │
     ├→ [Running] ⟷ [Health Checks]
     ├→ [Updated]
     └→ [Uninstalled] → [Resources Cleaned Up]
```

### Configuration Request Flow

1. Plugin installation triggers configuration requests
2. API server validates requests against capability providers
3. Configuration translator converts abstract requests to provider-specific configs
4. Terraform/Ansible apply changes
5. Changes are logged and linked to requesting plugin
6. Health checks verify successful configuration

### Standard Architecture (Opinionated)

**Required Components:**
- **Firewall**: OPNsense or pfSense (provider for `firewall` capability)
- **IDP**: Authentik (provider for `idp` capability)
- **Web Proxy**: Caddy or Traefik (provider for `web` capability)
- **DNS**: Technitium or internal (provider for `dns` capability)

<!-- COMMENT: no, prefer knot here -->

**Network Zones:**
- **Home** (192.168.10.0/24): User devices, trusted endpoints
<!-- COMMENT: No, prefer 192.168.0.0/24 -->
- **DMZ** (192.168.20.0/24): Public-facing services
<!-- COMMENT: No, prefer 10.0.10/24 -->
- **App** (192.168.30.0/24): Internal applications
<!-- COMMENT: No, prefer 10.0.20/24 -->
- **Secure** (192.168.40.0/24): Sensitive services (secrets, backups, IDP)
<!-- COMMENT: No, prefer 10.0.30/24 -->

**Firewall Rules (Default):**
- Home → DMZ: HTTP/HTTPS only
- Home → App: HTTP/HTTPS, SSH (with IDP auth)
- Home → Secure: None (admin only)
- DMZ → Internet: Restricted outbound
- App → DMZ: Application-specific
- App → Secure: LDAP, secrets API
- Secure → *: Minimal

---

## Comparison to Existing Solutions

| Feature | HomeLab Plugin System | Kubernetes | Cloudron | Ansible Galaxy | Docker Compose |
|---------|----------------------|------------|----------|----------------|----------------|
| **Infrastructure Management** | ✅ VLANs, firewall, networking | ❌ Container networking only | ❌ Container only | ⚠️ Manual | ❌ |
| **Plugin Marketplace** | ✅ With ratings, signatures | ✅ Helm Hub | ✅ Built-in app store | ⚠️ Galaxy (no ratings) | ❌ |
| **Dependency Resolution** | ✅ Declarative | ✅ Via Helm | ⚠️ Limited | ❌ | ⚠️ Via depends_on |
| **Cross-Service Config** | ✅ Core feature | ⚠️ Via Operators | ❌ | ❌ | ❌ |
| **User-Friendly UI** | ✅ | ❌ (complex) | ✅ | ❌ | ❌ |
| **Resource Requirements** | ⚠️ Moderate (1 VM per service) | ❌ Heavy (K8s overhead) | ✅ Light | ✅ Light | ✅ Light |
| **Learning Curve** | ✅ Low | ❌ Steep | ✅ Low | ⚠️ Moderate | ✅ Low |
| **Bare Metal Support** | ✅ | ❌ | ❌ | ✅ | ❌ |
| **Security-First Design** | ✅ Multi-zone, mandatory IDP | ⚠️ Complex RBAC | ⚠️ Basic | ❌ Manual | ❌ Manual |
| **Enterprise-Grade** | ❌ Home lab focus | ✅ | ❌ | ✅ | ❌ |

**Summary:** This system occupies a unique niche - infrastructure-first home lab management with the ease of Cloudron but the flexibility of Kubernetes operators, purpose-built for self-hosted environments.

<!-- COMMENT: Oh! Hello Cloudron! Yes, this is a great example of a competitor. I can see that it's pretty similar. Clearly they are trying to make a business out of what they're up to. What is their system written in? Can you do a deeper competitive analysis of this? Do they orchestrate apps to work together? It looks like they are primarily focused on running on a VPS.  -->

---

## Key Challenges and Risks

### Technical Challenges

#### 1. **State Management Complexity** ⚠️ HIGH
- **Challenge**: Multiple sources of truth (Terraform state, Ansible facts, service configs, DB state)
- **Risk**: Configuration drift, inconsistent state, failed rollbacks
- **Mitigation**:
  - Single source of truth in system database
  - Periodic reconciliation jobs
  - Immutable infrastructure where possible
  - Comprehensive audit logging

#### 2. **Transaction Rollback** ⚠️ HIGH
<!-- COMMENT: Maybe not MVP -->
- **Challenge**: Plugin install modifies firewall, DNS, IDP, then fails on the service itself
- **Risk**: Partially applied configuration, inconsistent state
- **Mitigation**:
  - Two-phase commit pattern
  - Dry-run mode for all operations
  - Checkpoint/restore mechanism
  - Compensating transactions for rollback

#### 3. **Security Boundaries** ⚠️ HIGH
- **Challenge**: Plugins can modify critical infrastructure (firewall, auth)
- **Risk**: Malicious or buggy plugin compromises entire lab
- **Mitigation**:
  - Capability-based security model (explicit permissions)
  - Sandbox plugin execution
<!-- COMMENT: Maybe not MVP -->
  - Digital signatures and author verification
  - Security audits before marketplace publication
  - Runtime monitoring and anomaly detection
<!-- COMMENT: Maybe not MVP -->

#### 4. **Conflict Resolution** ⚠️ MEDIUM
- **Challenge**: Two plugins want incompatible configurations
- **Risk**: Installation failures, unclear error messages
- **Mitigation**:
  - Explicit conflict detection in dependency resolver
  - User-friendly conflict resolution UI
  - Migration wizards for capability replacement
  - Semantic versioning for capabilities

#### 5. **Network Complexity** ⚠️ MEDIUM
- **Challenge**: Automatic VLAN assignment, IP allocation, firewall zone placement
- **Risk**: IP conflicts, incorrect zone placement (security issue)
- **Mitigation**:
  - IPAM (IP Address Management) system
  - Zone placement rules based on service risk profile
  - User review of network changes before apply
  - Network simulation/validation

#### 6. **Provider Abstraction** ⚠️ MEDIUM
- **Challenge**: Supporting multiple firewall implementations (OPNsense, pfSense, iptables)
- **Risk**: Leaky abstractions, lowest-common-denominator features
- **Mitigation**:
  - Version 1.0: Opinionated stack (OPNsense, Authentik, Caddy)
<!-- COMMENT: for MVP we're going with iptables, Authentik, Caddy-->
  - Provider plugin system for alternative implementations
  - Capability versioning for advanced features

#### 7. **Plugin Testing Burden** ⚠️ MEDIUM
- **Challenge**: Plugin authors need to test against many configurations
- **Risk**: Low-quality plugins, broken installations
- **Mitigation**:
  - Standard test suite in SDK
  - CI/CD integration for automated testing
  - Beta testing track in marketplace
  - Community testing before stable release

### Business/Product Challenges

#### 8. **Chicken-and-Egg Problem** ⚠️ HIGH
- **Challenge**: Marketplace needs plugins, developers need users
- **Risk**: Ghost town marketplace, low adoption
- **Mitigation**:
  - Launch with 20+ first-party plugins (common services)
  - Partner with popular self-hosted projects
  - Import from existing ecosystems (Ansible Galaxy, Docker Compose)
<!-- COMMENT: Can we import from cloudron? They at least have a great list to review -->
  - Incentivize early plugin developers

#### 9. **Maintenance Burden** ⚠️ MEDIUM
- **Challenge**: Plugins depend on upstream projects that change/break
- **Risk**: Abandoned plugins, broken installations
- **Mitigation**:
  - Plugin health monitoring (automated tests)
  - Deprecation warnings and automated migrations
  - Community maintenance model (adopt orphaned plugins)
  - Sponsored plugins for critical services

#### 10. **Trust and Security** ⚠️ HIGH
- **Challenge**: Users need to trust plugins with root access to infrastructure
- **Risk**: Low adoption due to security concerns
- **Mitigation**:
  - Rigorous security review for popular plugins
  - Bug bounty program
  - Transparent security practices
  - Insurance/liability model (stretch goal)

---

## Success Metrics

### Adoption Metrics
- **Primary**: Monthly Active Installations (MAI)
- New installations per month
- Retention rate (% still running after 3/6/12 months)

### Ecosystem Health
- Total plugins in marketplace
- Average plugins per installation
- Plugin download velocity
- Active plugin developers

### User Experience
- Time to first working service (target: < 45 minutes)
- Plugin installation success rate (target: > 95%)
- User satisfaction score (NPS)
- Support ticket volume

### Technical Health
- System uptime
- Plugin installation failure rate
- Configuration drift incidents
- Security vulnerabilities reported/fixed

### Community
- GitHub stars/forks
- Active Discord/forum members
- Contribution rate (PRs, plugin submissions)
- Documentation page views

---

## Development Phases

### Phase 0: Proof of Concept (3 months)
- Core API server with basic plugin management
- Single plugin example (Miniflux)
- Manual installation (no marketplace)
- OPNsense + Authentik + Caddy integration
- **Goal**: Validate technical feasibility

### Phase 1: MVP (6 months)
- Web UI (basic)
- 10 first-party plugins
<!-- COMMENT: knot, unbound, caddy, iptables, postfix/dovecot/opendkim, stoat, homebridge, authentik -->
- Plugin manifest v1.0
- Local plugin installation (no marketplace)
- Terraform + Ansible automation
- **Goal**: Alpha users can run the system

### Phase 2: Marketplace Alpha (6 months)
- Public plugin registry
- Plugin publishing workflow
- Digital signatures
- Community testing
- 30+ plugins
- **Goal**: Open to early adopters

### Phase 3: Beta Release (6 months)
- Polished web UI
- Security audits
- Documentation overhaul
- Migration tools (import from Docker Compose, etc.)
- **Goal**: Production-ready for power users

### Phase 4: 1.0 Release (6 months)
- User onboarding improvements
- Video tutorials
- Enterprise features (multi-tenancy, RBAC)
- Paid support options
- **Goal**: General availability

---

## Open Questions

### Technical
1. **VM vs. Container**: Should services run in VMs (heavier, more isolated) or containers (lighter, less isolated)? Or support both?
<!-- COMMENT: I think LXCs unless you have a good reason for k3s -->
2. **Proxmox-Only?**: Should we support other hypervisors (VMware, Hyper-V, XCP-ng) from day one or later?
<!-- COMMENT: proxmox-only -->
3. **State Storage**: SQLite (simpler) or PostgreSQL (more scalable)?
<!-- COMMENT: sqlite I think for now-->
4. **Secret Management**: Build our own wrapper around Ansible Vault or adopt HashiCorp Vault?
<!-- COMMENT: using ansible vault now. any reason to switch? -->
5. **Programming Language**: Go (performance, single binary) or Python (ecosystem, Ansible integration)?
<!-- COMMENT: I lean towards typescript since we also have a UI to build and it's performant. I could be persuaded to do golang, rust, or python. -->

### Product
6. **Freemium Model?**: Should marketplace be 100% free or allow paid plugins? Paid support tier?
<!-- COMMENT: Free -->

7. **Governance**: Foundation model (CNCF-style) or corporate-backed (Canonical-style)?
<!-- COMMENT: no idea. Too soon.-->
8. **Target Audience**: Focus on beginners (ease) or power users (flexibility) for v1.0?
<!-- COMMENT: beginners -->
9. **Plugin Approval**: Require manual review for all plugins or only "verified" tier?
<!-- COMMENT: Don't know -->
10. **Naming**: "HomeLab Plugin System" is generic. What's the brand name? (e.g., "LabForge", "HomeLab OS", "Proxmate")
<!-- COMMENT: This will need some work. perhaps `iamtheinternet.org` -->

### Business
11. **Monetization**: How does the project sustain itself? (Donations, paid hosting, support contracts, managed service)
<!-- COMMENT: Too soon -->
12. **Competition**: How to differentiate if Cloudron/YunoHost pivot to infrastructure support?
<!-- COMMENT: What abous CasaOS? Maybe that's what I want. THough it looks like it pivoted to zimaOS with a NAS focus? -->
<!-- COMMENT: younohost.org looks awesome! why wouldn't I just do this?-->

13. **Legal**: Liability if a plugin causes data loss or security breach?
14. **Hardware Partners**: Partner with mini-PC manufacturers (Minisforum, System76) for pre-configured hardware?

---

## Next Steps

1. **Validate Assumptions**: Interview 20-30 home lab operators (Reddit r/homelab, Discord) to validate problem statement
2. **Technical Spike**: Build proof-of-concept for plugin installing service + configuring firewall rule
3. **Competitive Analysis**: Deep dive into Cloudron, YunoHost, CasaOS, Runtipi architectures
4. **Community Building**: Create Discord, GitHub org, early landing page
5. **Name + Brand**: Finalize project name and visual identity
6. **Funding**: Evaluate grant opportunities (NLnet, Prototype Fund, GitHub Sponsors)
7. **Partnerships**: Reach out to OPNsense, Authentik, Proxmox teams for collaboration

---

## Appendix: Example Plugin Scenarios

### A1: Email Stack Plugin

**User Goal**: Install complete email server (SMTP + IMAP)

**Plugin Manifest**:
```yaml
name: email-stack
version: 1.0.0
requires: [firewall, dns, idp, web]
provides: [email, smtp, imap]
# COMMENT: provides has three entries: email, smtp, and imap. "email" seems like a combination of "smtp" and "imap", so why is it listed separately? What's the difference between `provides: [smtp, imap]` and `provides: [email, smtp, imap]`?

resources:
  vm:
    name: mail
    vcpus: 2
    memory: 4GB
    disk: 100GB
    zone: dmz

configurations:
  firewall:
    - allow: inbound smtp port 25 from internet
    - allow: inbound smtps port 465, 587 from internet
    - allow: inbound imaps port 993 from internet
    - allow: outbound smtp port 25 to internet
    - allow: inbound ldap port 389 from app zone
  dns:
    - register: mail.domain.com -> 192.168.20.50
    - mx_record: domain.com -> mail.domain.com priority 10
  web:
    - reverse_proxy: /webmail -> :8080
  idp:
    - ldap_service_account: cn=mail,dc=homelab
    - groups: [email_users]

secrets:
  - db_password
  - dkim_private_key
  - ssl_cert

install:
  playbook: install.yml
```

**What Happens**:
1. User clicks "Install Email Stack"
2. System resolves dependencies (all satisfied)
3. System shows preview:
   - Create VM `mail` in DMZ (192.168.20.50)
   - Add 6 firewall rules
   - Register DNS `mail.domain.com`
   - Create LDAP service account in Authentik
   - Add reverse proxy for Roundcube webmail
   - Generate secrets (DB password, DKIM key)
4. User approves
5. Terraform creates VM
6. Ansible installs Postfix, Dovecot, Roundcube
7. Ansible configures LDAP auth against Authentik
8. System applies firewall rules via OPNsense API
9. System adds Caddy reverse proxy config
10. System performs health check (SMTP 25 responding)
11. Installation complete

**Result**: User can now send/receive email at user@domain.com using IMAP/SMTP, authenticated via Authentik, accessible via webmail at https://domain.com/webmail

### A2: Mattermost Plugin Depending on Email

**User Goal**: Install Mattermost chat (requires email for notifications)

**Dependencies**: `requires: [email, idp, web]`

**If email not installed**: System shows "Email plugin required. Install Email Stack first? [Yes] [No]"

**If email installed**: Proceeds with installation, automatically configures Mattermost to use existing email service for SMTP.

---

## Document History

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | 2026-03-03 | Claude (with pbanka) | Initial PRD creation |

