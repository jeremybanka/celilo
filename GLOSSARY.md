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
: Physical or virtual server that runs Celilo, module API services, and orchestrates deployments to other infrastructure. Typically resides in the `internal` zone with routes to all zones (which is why it can reach segmented zones directly, unlike an unmanaged device).

**In-fleet** / **off-fleet**
: A *governance* boundary, not a deploy boundary. A system is **in-fleet** when
celilo governs it — celilo can run a managed daemon there, bind a port, drive the
firewall, and put the box on the admin VPN. It is **off-fleet** when celilo can
*place files on it and control nothing else*: a third-party web host (a cPanel/SSH
shared account, say) that owns its own domain, DNS, TLS certificate, web server,
runtime, network and uptime. celilo deploys TO an off-fleet host but does not
govern it — it is a leaf, not a fleet citizen, with no `DeployedSystem`, no zone,
no IPAM and no Ansible. The test is not "is it ours?" but "can celilo run a daemon,
bind a port, control the firewall, or join it to the VPN there?"

**external_web**
: The capability for publishing a built static site to an **off-fleet** host — a
subfolder route under a domain the host already serves (`publishStaticSite`). The
counterpart to `public_web` (caddy), which owns TLS, public and split-horizon DNS,
and firewall ingress for the routes it serves. `external_web` allocates none of
that (the host already owns it, and an unprivileged jailed account couldn't
anyway) and rejects publishing to `/`, where the host's own site lives. The two
share a call signature so a content module can target
`capabilities.external_web ?? capabilities.public_web`. Provider:
`generic-cpanel-hosting-provider`.

**private_web**
: The capability for serving a hostname to the **fleet only** — internal DNS, a
certificate from an authority celilo runs, and no public exposure whatsoever: no
registrar call, no ACME, no port-forward. A SIBLING of `public_web` rather than a
flag on it, because `public_web` treats an unreachable route as a deploy failure
and publishes a public A record to prevent one, throwing when it cannot; a
`private: true` flag would invert that capability's central invariant, making the
thing it treats as a failure into the requested outcome. The consumers are
systems and people already inside the fleet, so the ingress lives in the
`internal` zone and a device that cannot already reach that zone cannot reach the
service at all — that is the design, not a gap. Exposes `getCaCertificate()` so a
consumer can ship the internal CA alongside whatever it hands a user, since a
client that does not trust that CA gets a certificate warning on a page whose
whole purpose is to be trusted with credentials. Provider: `caddy-internal`,
which — unlike the framework-provided `public_web` — keeps its route table in its
**own module config** rather than celilo's `web_routes`: the public caddy derives
its served hostnames from every row of that table, so a private route stored
there would be picked up and served publicly (celilo#846).

  The three invite guessing from their names, so:

  | | who may reach it | DNS | certificate | celilo governs the host |
  |---|---|---|---|---|
  | `public_web` | the internet | public + split-horizon | ACME / public CA | yes |
  | `private_web` | the fleet only | internal view only | celilo's internal CA | yes |
  | `external_web` | the internet | the host's, already published | the host's | **no** — off-fleet leaf |

**Timer Event**
: A `timer.tick.<interval>` event the standing event-bus dispatcher emits on a fixed menu of intervals (`5m`, `15m`, `1h`, `1d`). Only emitted when a subscriber's pattern matches (no junk events) and the interval has elapsed since the last emission; missed ticks are never backfilled. Modules consume them through ordinary manifest `subscriptions:` — e.g. namecheap's `refresh_registrations` hook subscribes to `timer.tick.15m` to re-assert its DDNS records. See `apps/celilo/designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md`.

## Terms of Art — overloaded words

celilo reuses ordinary words for narrow concepts. The entries below are the
ones that have caused real bugs by being read in the wrong sense. **Two rules
govern how to write about the network model:**

1. **When you write `internal`, name which of the three senses you mean** (see
   below). It is the single most overloaded word in the project.
2. **Never pin a literal address to a zone role.** Zone subnets are operator
   configuration — they are NOT canonical. A literal in a spec, test, or doc
   (`10.0.10.10`, `192.168.x`, even "10-net") reads as authoritative and leaks
   into tests and production as if it were. Describe zones by role and
   reachability relationship (`internal`/`dmz`/`natIp`/"zone-side IP"), never by
   address. (The codebase already hedges every subnet it mentions with "e.g.".)

**`internal` — THREE distinct meanings:**

1. **The `internal` placement zone** — a semi-trusted network protected by a
   firewall (NAT outbound, port-forward inbound) from the uncontrolled `outside`
   internet. It MAY host the internal DNS resolver, and MAY host the celilo-mgmt
   deployment (co-locating management here is valid but not the most secure
   topology) — but neither *defines* the zone; the firewall posture does. The
   `dmz`/`app`/`secure` zones are the firewall-segmented zones that appear when a
   firewall module is deployed; `secure-mgmt` is celilo's own control plane — the
   management server and management-plane modules — sitting outside the
   dmz→app→secure data-plane chain and reaching every tier by trust, so placement
   there is a privilege decision; `external` (cloud/VPS) is the sixth
   `NetworkZone`, deployable only once a VPS container-service (e.g. Digital
   Ocean) is configured.
   Older docs call this the **"Home"** network — prefer `internal`; "home" wrongly
   implies a residence, but the same topology applies to a business or any
   environment.
2. **A split-horizon "internal zone"** — the internal DNS *view* of a domain
   (the resolver's answers for, e.g., `celilo.computer`). A DNS concept, unrelated
   to placement.
3. **Loose "internal" / "private"** — anything behind the firewall. Acceptable in
   casual prose; in normative text (specs, acceptance criteria, code comments)
   name the specific zone instead.

**`zone`** (placement/security zone)
: One of `internal` / `dmz` / `app` / `secure` / `secure-mgmt` / `external`. The
canonical list is `NETWORK_ZONES` in `apps/celilo/src/db/schema.ts`, from which
the `NetworkZone` type is derived; `capabilities/well-known.ts` re-exports it.
Check the array rather than a prose copy. A celilo placement boundary — NOT
a DNS zone, and not synonymous with a VLAN (a zone *maps to* a network the
operator configures, but the zone is the role, the subnet is the config).

**`natIp` vs zone-side IP**
: **natIp** — the firewall's LAN-side DNAT ingress address: the role by which a
device on the `internal` network reaches a service that lives in a
firewall-segmented zone. The internal resolver answers caddy-fronted public
hostnames with the natIp for exactly this reason (split-horizon; caddy registers the natIp, not its dmz IP, celilo#163 / celilo#164).
**Zone-side IP** — a service's own container address inside its segmented zone
(e.g. caddy's address in `dmz`). Unmanaged LAN devices have no route to a
zone-side IP — only the management server (which has routes to all VLANs) and
peers within the segmentation do. A public hostname resolving to a zone-side IP
instead of the natIp is the celilo#170 bug class (system identity must not
collide with public FQDNs).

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
: How a module exposes capability functions to other modules. **As built**, these are invoked **in-process** via the capability loader (`apps/celilo/src/hooks/capability-loader.ts`), wired into hook contexts — a module calls `context.capabilities.<name>.<fn>()`. The tRPC HTTP proxy described in early design docs (a systemd service under `/api/functions/<capability>/*`) was never built.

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
- `PAUSED` - Deployed, but deliberately taken out of the control plane (see **Paused**)

**Paused**
: A module that is still deployed and still running, but that celilo has stopped
  *driving*. A paused module receives no dispatched events and no timer-driven
  hooks, its health checks do not run, and its alerts are suppressed. Its
  configuration, secrets, IPAM/VMID allocation and zone placement are preserved
  untouched, and `on_uninstall` is NOT run — a pause is not a partial uninstall.

  Three things people reliably get wrong about it:

  1. **Paused does not mean stopped.** The data plane keeps serving by default.
     Capability consumption is deploy-time, so a consumer only has to stop
     participating in the control plane for its provider to be replaced
     underneath it. Pausing `caddy` to swap the *firewall* would otherwise take
     every website down for no reason. `--stop-infra` is the opt-in that does
     stop the container.
  2. **Unpausing is a redeploy, not a flag flip.** That redeploy is the whole
     mechanism: it re-resolves the module's capabilities against whatever
     providers exist at that moment, which is how a consumer rebinds after its
     provider was replaced, and how provider-local state (port forwards,
     DHCP-handed-out DNS) is recreated from the consumers that own it. A failed
     unpause leaves the module paused rather than live and mis-bound.
  3. **A pause is a degraded state, not a neutral one.** Because it suppresses
     the alerting that would report the module as down, `system doctor` fails on
     ANY paused module whatever its age, and every management-API response
     carries a warning while anything is paused.

  Its reason for existing is that `module remove` refuses while an unpaused
  module depends on the target's capabilities: pausing the consumers is what
  makes replacing a capability provider possible. See
  `openspec/changes/module-pause-lifecycle/`.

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

**Zones / VLANs**
: A zone is a placement/security boundary; each maps to a network the operator
configures. **The subnets below are illustrative examples, NOT canonical — zone
addressing is never defaulted** (see Terms of Art, rule 2). The zones:
- **internal** (semi-trusted LAN; older docs: "Home"; e.g. 192.168.0.0/24)
  - a semi-trusted network behind the firewall (NAT outbound, port-forward inbound),
    shielded from the `outside` internet. MAY host the internal DNS resolver and/or
    the celilo-mgmt deployment (co-locating mgmt is valid but less secure) — neither
    defines the zone; the firewall posture does. Devices here reach segmented zones
    only via the firewall natIp; only the management server has routes to all zones.
- **dmz** (e.g. 10.0.10.0/24) - public-facing services (caddy reverse proxy, external DNS)
- **app** (e.g. 10.0.20.0/24) - internal applications (Grafana, etc.)
- **secure** (e.g. 10.0.30.0/24) - sensitive services (Authentik IDP)
- **external** - cloud/VPS hosts outside the internal network (no VLAN); a deployable
  zone only once a VPS container-service (e.g. Digital Ocean) is configured.

`dmz`/`app`/`secure` appear when a firewall module is deployed; `external` is for
infrastructure hosted off-network. See Terms of Art for the three meanings of
"internal" and the natIp-vs-zone-side-IP distinction.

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
: TypeScript-first schema validation library. Used in Celilo for application code validation (environment variables, the remote-API message boundary, internal APIs). Provides type-safe validation with automatic TypeScript type inference. Complements JSON Schema by handling application-level validation while JSON Schema handles module configuration validation.

## UI/Frontend

**Module Federation**
: Webpack/Vite feature that allows modules to provide UI components dynamically loaded into Celilo's frontend.

**Module UI**
: Optional React components provided by a module, loaded at `/modules/<module_id>/ui`.

**Jotai**
: Atomic state management library used for shared client-side state (sidebar, theme, filters).

**tRPC**
: Type-safe RPC framework. **Planned in early design docs but never implemented** — there is no tRPC layer in the codebase. Operator-facing remote access is the **SSH-based remote API** (`celilo --remote` / `api-serve`; see `openspec/changes/replace-ssh-cli-api/proposal.md`). Internal type-safety uses shared TypeScript types + Zod validation at boundaries.

## Operations

**Remote API** (`celilo --remote`)
: Drive celilo on the management server from a client over SSH, instead of screen-scraping `ssh <host> celilo …`. A typed, streamed NDJSON protocol with per-operation authz and mid-run interviews. Client: `celilo --remote <ssh-dest> <command>` (or `CELILO_REMOTE`). Full design: `openspec/changes/replace-ssh-cli-api/proposal.md`.

**`api-serve`**
: The server side of the remote API — `celilo api-serve --principal=<id>`, run by sshd as the **forced command** for an enrolled key. Authorizes each command against the principal's grants (deny-by-default), runs it, streams the result back. Not an operator-typed command; it's the SSH entry point.

**`celilo-api` (account)**
: The dedicated, non-root OS account whose `authorized_keys` holds the forced-command lines. A key in it grants API access only (forced command + `no-pty`), never a shell. Membership in the `celilo` group lets the wrapper sudo-drop into the `celilo` user so `api-serve` gets DB access. Created by the `celilo-bootstrap` deb.

**Principal** (API)
: A named remote-API identity (`api_principals` table): a name + SSH public key + a set of `command:subcommand` grants. Managed with `celilo api grant|list|revoke`. The forced command injects the principal, so authz keys off it. Not to be confused with a module or a machine.

**Health Check**
: Periodic validation that a module's services are running correctly. Can be HTTP endpoint check, process check, or custom script.

**Rollback**
: Reverting to previous module state after failed update. Not all operations are rollback-safe.

**Cleanup**
: Removing failed deployment artifacts. Terraform destroys created resources; partial state may require manual cleanup.

**Dry Run**
: Validation mode that shows what would happen without actually deploying. Available for Terraform and Ansible operations.
