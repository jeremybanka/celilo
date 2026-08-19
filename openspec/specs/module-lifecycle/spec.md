# Module Lifecycle and Variable Resolution

## Purpose

A celilo module is a self-contained directory that declares everything needed to
deploy and manage a service: its capability provisions and requirements, its
configuration and secret schemas, its infrastructure requirements, its templates,
and its lifecycle hooks. This capability defines how celilo carries a module from
import through deployment: the installation state machine, the variable-resolution
framework (`$self` / `$system` / `$secret` / `$system_secret` / `$capability`),
signed packaging and integrity auditing, and cross-module capability calls.

## Requirements

### Requirement: Module categories

Celilo SHALL support three module categories, distinguished by how they obtain a
host and what generation steps apply:

- **Full Infrastructure** — provisions a new container/VM via a container service;
  declares an infrastructure requirement plus terraform and ansible; generation
  runs Terraform then Ansible (e.g. caddy, homebridge).
- **Earmarked Machine** — configures a pre-existing machine-pool entry; declares no
  new infrastructure; work is done by hooks and/or Ansible, with no Terraform
  (e.g. iptables).
- **External Service** — configures an external API/device; declares no
  infrastructure, no Terraform, no Ansible; work is done entirely by hooks
  (e.g. namecheap, greenwave).

#### Scenario: Full-infrastructure module provisions and configures

- **WHEN** a full-infrastructure module is deployed and a container service is
  selected
- **THEN** celilo SHALL run Terraform to provision the container and then Ansible
  to configure it

#### Scenario: External-service module runs hooks only

- **WHEN** an external-service module is deployed
- **THEN** celilo SHALL run neither Terraform nor Ansible, performing all work
  through the module's hooks

### Requirement: Installation state machine

Each module installation SHALL progress through a well-defined state machine, and
every state transition SHALL be recorded for audit (from-state, to-state,
timestamp, and whether triggered by user, system, or module event). The nominal
happy-path sequence is:

`imported → validated → install_requested → configured → generating → deploying → installed`

with additional states including `waiting_for_prerequisites`, `building`,
`deploying_terraform`, `deploying_ansible`, `health_checking`,
`post_install_hooks`, `uninstalling`, and `uninstalled`.

#### Scenario: Import establishes the initial state

- **WHEN** a module's files are imported and its structure verified
- **THEN** the installation SHALL enter the `imported` state

#### Scenario: Deployment completion

- **WHEN** deployment finishes and health checks pass
- **THEN** the installation SHALL enter the `installed` state

#### Scenario: Transitions are auditable

- **WHEN** an installation moves from one state to another
- **THEN** celilo SHALL record the transition with a timestamp and its trigger

### Requirement: Module import and identifier validation

On import, celilo SHALL copy the module's files to module storage, verify the
basic structure (a parseable `manifest.yml`), and record the module and an initial
installation in the database. The module ID is taken from the manifest and SHALL
be validated before any path is derived from it.

A module ID SHALL match kebab-case (`^[a-z0-9]+(-[a-z0-9]+)*$`) and SHALL be
rejected if it contains `..`, a leading `/`, or a leading `.`, to prevent path
traversal. Users never see or supply module UUIDs — the kebab-case module ID is
the user-facing identifier.

#### Scenario: Valid module imports

- **WHEN** a module with a valid kebab-case ID and a parseable manifest is imported
- **THEN** celilo SHALL copy its files into module storage and record it in the
  `imported` state

#### Scenario: Path-traversal ID is rejected

- **WHEN** a module manifest declares an ID containing `..` or a leading `/` or `.`
- **THEN** celilo SHALL reject the import before deriving any filesystem path from
  the ID

### Requirement: Module validation

Before a module can be installed, celilo SHALL validate it and, on success,
transition it to `validated`. Validation SHALL check: the manifest's API version
is compatible; any present `user_config` / `secrets` JSON schemas compile (both
optional); capability declarations reference valid schemas (see capability-schema
conformance); required Terraform files exist and pass `terraform validate`; the
Ansible playbook exists and passes `--syntax-check`; and any declared build script
exists.

#### Scenario: Incompatible API version fails validation

- **WHEN** a module declares an API version celilo does not support
- **THEN** validation SHALL fail and the module SHALL NOT advance to `validated`

#### Scenario: Missing required Terraform fails validation

- **WHEN** a full-infrastructure module is missing its required Terraform entry file
  or that Terraform fails `terraform validate`
- **THEN** validation SHALL fail with an error identifying the problem

### Requirement: Signed package format

Celilo SHALL support distributing a module as a signed `.netapp` (Network
Application Package) — a gzipped tarball containing all module source files plus a
`checksums.json` and a `signature.sig`. `checksums.json` SHALL list an xxHash64
checksum for every packaged file. `signature.sig` SHALL be the HMAC-SHA256 of the
entire `checksums.json`, computed with the celilo master key, providing both
authenticity (only a master-key holder can produce a valid signature) and integrity
(any change to `checksums.json` invalidates it).

#### Scenario: Package carries checksums and a signature

- **WHEN** a module is packaged as `.netapp`
- **THEN** the package SHALL include a `checksums.json` of per-file xxHash64 hashes
  and a `signature.sig` that is the HMAC-SHA256 of `checksums.json` under the master
  key

### Requirement: Package build

`celilo module build <source-directory>` SHALL validate the directory contains a
manifest, scan it recursively excluding development artifacts (`.git/`,
`node_modules/`, `.DS_Store`, and any pre-existing `*.netapp`/`checksums.json`/
`signature.sig`), compute per-file xxHash64 checksums, sign the resulting
`checksums.json`, and emit `<module-id>.netapp`.

#### Scenario: Build excludes dev artifacts

- **WHEN** a module directory containing `.git/` and `node_modules/` is built
- **THEN** those paths SHALL be excluded from the package's checksums and contents

### Requirement: Fail-fast package import verification

When importing a `.netapp` package, celilo SHALL verify the signature before
trusting any packaged data: recompute the HMAC-SHA256 of `checksums.json` and
compare it to `signature.sig`, rejecting immediately on mismatch. Only after the
signature verifies SHALL celilo parse `checksums.json`, confirm every expected file
exists with a matching checksum, reject unexpected extra files, validate the
manifest, reject a duplicate module, copy files to storage (excluding
`checksums.json`/`signature.sig`), and record an integrity record for the module.

#### Scenario: Tampered package is rejected before parsing

- **WHEN** a `.netapp` package's `checksums.json` does not match its `signature.sig`
- **THEN** celilo SHALL reject the import immediately, before parsing checksums or
  copying any file

#### Scenario: Modified file is detected

- **WHEN** the signature verifies but a packaged file's checksum does not match its
  entry in `checksums.json`
- **THEN** celilo SHALL reject the import

### Requirement: Directory import without integrity tracking

Celilo SHALL also support importing a module directly from a local directory for
development and testing. A directory import SHALL NOT record an integrity record;
integrity tracking is available only for package (`.netapp`) imports.

#### Scenario: Directory import skips integrity tracking

- **WHEN** a module is imported from a directory rather than a `.netapp` package
- **THEN** celilo SHALL import it without recording per-file checksums, and later
  auditing SHALL report that no verification is possible

### Requirement: Runtime integrity audit

`celilo module audit <module-id>` SHALL, for a package-imported module, re-scan the
module directory against the stored checksums and report every discrepancy
categorized as MODIFIED (checksum mismatch), MISSING (expected file absent), or
EXTRA (file not in the original package). A module with no integrity record SHALL
be reported as unverifiable rather than passing.

#### Scenario: Audit flags tampering categories

- **WHEN** a module directory has a changed file, a deleted file, and an added file
  relative to its stored checksums
- **THEN** the audit SHALL report the file as MODIFIED, MISSING, and EXTRA
  respectively

### Requirement: Prerequisite capability check and cascading

Before configuring an installation, celilo SHALL verify that every capability the
module requires is provided by an installed module and satisfies any declared
version constraint. If a required capability is unavailable, the installation SHALL
transition to `waiting_for_prerequisites` and halt rather than proceed. When a
capability is subsequently registered, celilo SHALL re-check waiting installations
and resume any whose prerequisites are now met.

#### Scenario: Missing capability blocks installation

- **WHEN** a module requires a capability that no installed module provides
- **THEN** the installation SHALL enter `waiting_for_prerequisites` and not proceed
  to configuration

#### Scenario: Registering a capability unblocks a waiting module

- **WHEN** a module that was waiting on capability X exists, and a newly installed
  module registers capability X
- **THEN** celilo SHALL re-evaluate the waiting module and resume its installation
  if all prerequisites are now satisfied

### Requirement: Infrastructure selection

At generation time celilo SHALL select a host for a module by zone, preferring a
container service and falling back to the machine pool: first any container service
that can provision to the module's required zone; otherwise any machine-pool entry
in that zone with sufficient free capacity; otherwise fail with guidance to add a
service or a machine. No module SHALL be hardcoded to only container services or
only machines — all modules use this same algorithm. The selected assignment SHALL
be recorded so in-use infrastructure can be protected from deletion. `requires.system`
is the minimum needed to select or provision a host, not the deployed instance size.

#### Scenario: Container service preferred over machine pool

- **WHEN** both a container service and a capacity-sufficient machine exist for the
  module's zone
- **THEN** celilo SHALL select the container service

#### Scenario: Machine-pool capacity is enforced

- **WHEN** no container service serves the module's zone and the only machine in
  that zone lacks free CPU/memory/disk for the module's `requires.system` minimum
- **THEN** that machine SHALL NOT be selected

#### Scenario: No infrastructure fails with guidance

- **WHEN** no container service and no capacity-sufficient machine exist for the
  required zone
- **THEN** celilo SHALL fail with an error telling the operator to add a container
  service or a machine for that zone

### Requirement: Deployment path branches on infrastructure type

Deployment SHALL branch on the selected infrastructure type. For a container
service, celilo SHALL run Terraform to provision the host, resolve the Terraform
outputs (e.g. the assigned IP) into the module's `$self` variables, record the
container metadata, then run Ansible. For a machine-pool entry, celilo SHALL skip
Terraform entirely and run Ansible only, targeting the machine's known address and
SSH credentials.

#### Scenario: Container-service deployment resolves outputs between phases

- **WHEN** a module is deployed onto a container service
- **THEN** celilo SHALL run Terraform, resolve its outputs into `$self` variables,
  and only then run Ansible with those resolved values

#### Scenario: Machine-pool deployment skips Terraform

- **WHEN** a module is deployed onto a machine-pool entry
- **THEN** celilo SHALL run Ansible only, with no Terraform phase

### Requirement: Variable reference syntax

Celilo templates SHALL support two variable-reference syntaxes: simple
`$type:path` (terminating at whitespace, punctuation, or a closing quote) and
braced `${type:path}` for concatenation with adjacent text. The colon after the
type prefix SHALL distinguish celilo variables from Terraform references: celilo
uses `type:` (a colon), whereas Terraform's `${var.x}` / `${local.x}` use a dot and
SHALL be left untouched, so both may coexist in a `.tpl` file.

#### Scenario: Braced syntax concatenates

- **WHEN** a template contains `"${self:disk}G"`
- **THEN** celilo SHALL resolve `self:disk` and append the literal `G`

#### Scenario: Terraform references are not touched

- **WHEN** a `.tf.tpl` file contains `${var.hostname}` alongside `${self:vmid}`
- **THEN** celilo SHALL resolve only the colon-delimited celilo variable and leave
  the dot-delimited Terraform reference for Terraform

### Requirement: Variable types and resolution sources

Celilo SHALL resolve five variable types, each from a distinct source:

- `$capability:<name>.<path>` — a JSON path into the data of the named capability,
  looked up from the capability registry; paths are the canonical paths celilo
  defines, so any provider of that capability is interchangeable.
- `$self:<path>` — the module's own values, from its Terraform outputs, its user
  configuration, or a computed expression, per the manifest declaration.
- `$system:<path>` — celilo system configuration, always available (e.g. per-zone
  network parameters keyed by zone role, and container-service defaults). Concrete
  addresses come from operator configuration, never literals baked into celilo.
- `$secret:<name>` — a decrypted module secret.
- `$system_secret:<name>` — a decrypted system-wide secret.

An unknown type prefix or an unresolvable path SHALL raise an error rather than
resolve to empty.

#### Scenario: Capability variable resolves through canonical path

- **WHEN** a template references `$capability:dns_external.server.ip.primary`
- **THEN** celilo SHALL look up the `dns_external` capability's registered data and
  return the value at `server.ip.primary`, regardless of which module provides it

#### Scenario: Unknown variable type errors

- **WHEN** a template contains a `$`-reference whose type prefix is none of the five
  known types
- **THEN** celilo SHALL raise an error

### Requirement: Secrets are module-scoped

`$secret:<name>` SHALL always resolve to a secret owned by the referencing module —
secrets are namespaced per module. One module SHALL NOT read another module's
secrets via `$secret:`; the only cross-module data path is an explicit capability
call. `$system_secret:<name>` resolves to a system-scoped secret shared across
modules.

#### Scenario: Same secret name is per-module

- **WHEN** both `caddy` and `authentik` reference `$secret:db_password`
- **THEN** each SHALL receive its own module's `db_password`, not the other's

### Requirement: Variable declaration and resolution ordering

A module SHALL declare in its manifest the variables it uses and each variable's
source: `user_config` (from the configuration interview), `terraform_output` (from
Terraform after apply), `computed` (derived from other variables), `capability`
(from another module's capability data), or `system` (celilo configuration).
Celilo SHALL resolve variables in dependency order: system, user-config, and
capability variables are resolvable immediately; `terraform_output` variables are
resolvable only after Terraform applies; `computed` variables that depend on
Terraform outputs are resolved after those outputs exist. Variables declared in
`variables.declares` are for the module's own use (referenced as `$self:`) and are
NOT exposed to other modules.

#### Scenario: Terraform-output variable resolved post-apply

- **WHEN** a variable declares `source: terraform_output`
- **THEN** celilo SHALL leave it unresolved until Terraform applies, then resolve it
  from the Terraform output and persist it as a `$self` variable

#### Scenario: Declared variables stay internal

- **WHEN** a module declares a variable in `variables.declares`
- **THEN** that value SHALL be referenceable only within the module as `$self:` and
  SHALL NOT be visible to other modules

### Requirement: Capability schema conformance

Cross-module data SHALL flow only through capabilities that conform to celilo's
canonical, versioned capability schemas — modules do not define the shape of a
standard capability, celilo does. At import, a module's `capabilities.provides`
declarations SHALL be validated to reference a known standard schema (name +
version) or, for a capability marked `custom`, a module-supplied schema that
exists. After deployment, the capability data a module registers SHALL be validated
against that canonical schema, and registration SHALL fail if required fields are
missing. Custom capabilities are permitted for module-specific needs but are not
interchangeable and SHOULD be avoided where a standard capability exists.

#### Scenario: Non-standard capability declaration rejected at import

- **WHEN** a module declares it provides a standard capability at a version with no
  matching canonical schema
- **THEN** import validation SHALL fail

#### Scenario: Incomplete capability data rejected at registration

- **WHEN** a module registers capability data missing a field the canonical schema
  requires
- **THEN** registration SHALL fail and the module SHALL NOT complete installation

### Requirement: Capabilities expose data across modules

A module SHALL expose data to other modules by registering a capability, not
through `variables.declares`. After a provider is deployed, celilo SHALL register
its capability data (validated against the canonical schema), after which other
modules SHALL be able to reference it via `$capability:<name>.<path>`.

#### Scenario: Registered capability becomes referenceable

- **WHEN** a provider module registers a capability with data at `server.ip.primary`
- **THEN** another module SHALL be able to resolve
  `$capability:<name>.server.ip.primary` to that value

### Requirement: Cross-module function calls

A module SHALL be able to invoke functions provided by another module's capability
to obtain configuration data (e.g. an app requesting OIDC credentials from an IDP).
Such calls SHALL be declared in the manifest with the target capability, function
name, a phase controlling when the call runs, resolved parameters (which may
contain `$self:` references), and a `returns` mapping. Each returned field SHALL be
stored per its declared type: fields marked `type: secret` SHALL be encrypted at
rest, other fields stored as plaintext configuration. Every executed call SHALL be
recorded so it can be reversed on uninstall.

#### Scenario: Secret return value is encrypted

- **WHEN** a cross-module function returns a field declared `type: secret`
- **THEN** celilo SHALL store that field encrypted at rest and the plaintext-typed
  fields unencrypted

#### Scenario: Call requires an available provider

- **WHEN** a module invokes a function on a capability whose providing module is not
  installed and deployed
- **THEN** celilo SHALL fail the call rather than proceed

### Requirement: Uninstall cleanup

On module removal, celilo SHALL run the module's declared `on_uninstall` cleanup
functions (reversing cross-module state such as revoking OIDC clients, deleting
accounts, and removing DNS/proxy registrations) and then delete the module's own
data — its secrets, configuration data, recorded function calls, and installation
record. A cleanup function whose target provider is no longer available SHALL be
skipped rather than block removal.

#### Scenario: Cleanup reverses cross-module state

- **WHEN** a module that created an OIDC client and a DNS record is uninstalled
- **THEN** celilo SHALL invoke the declared cleanup functions to revoke the client
  and remove the record before deleting the module's own data

#### Scenario: Missing cleanup target is skipped

- **WHEN** an `on_uninstall` cleanup targets a provider module that has already been
  removed
- **THEN** celilo SHALL skip that cleanup and continue removing the module

### Requirement: Provider removal disregards paused dependents

Removing a module that provides capabilities SHALL be refused when another installed module
depends on one of those capabilities, naming the modules responsible. A module that is
**paused** SHALL NOT count as a dependent for this purpose, because a paused module cannot
return to service without a redeploy, and that redeploy re-resolves its capabilities against
whatever providers exist at that time.

The dependency relation SHALL treat a module as depending on a capability if it declares that
capability under either `requires` or `optional`. A refusal SHALL state which of the two
declarations makes each module a dependent, so an operator can tell a hard prerequisite from
an optional one and knows what pausing it implies.

This requirement deliberately does NOT exempt a dependent merely because another installed
module provides the same capability. Whether celilo should reason about provider
substitutability is a separate question, tracked in celilo#683; pausing is the mechanism this
change relies on.

#### Scenario: Removal is refused when a live consumer depends on the provider

- **WHEN** removal is requested for a module providing a capability that an installed,
  unpaused module declares under `requires`
- **THEN** celilo SHALL refuse the removal and SHALL name that consumer

#### Scenario: Removal proceeds when every dependent is paused

- **WHEN** removal is requested for a provider and every installed module depending on its
  capabilities is paused
- **THEN** celilo SHALL allow the removal

#### Scenario: A partially paused dependent set still blocks

- **WHEN** removal is requested for a provider, some of its dependents are paused and at
  least one is not
- **THEN** celilo SHALL refuse the removal and SHALL name only the dependents that are not
  paused

#### Scenario: An optional dependent is counted and identified as optional

- **WHEN** removal is requested for a provider whose only dependent declares the capability
  under `optional`, and that dependent is not paused
- **THEN** celilo SHALL refuse the removal and SHALL identify the dependency as optional
  rather than required

#### Scenario: Another provider existing does not by itself permit removal

- **WHEN** removal is requested for a provider, another installed module provides the same
  capability, and an unpaused module depends on it
- **THEN** celilo SHALL refuse the removal

### Requirement: Lifecycle hooks

Celilo SHALL define five lifecycle hook types, each a script receiving a
`HookContext` (module `config`, decrypted `secrets`, a `logger`, capability
function interfaces from provider modules, a `debug` flag, and a screenshot
directory):

- `validate_config` — after configuration, before deployment; tests external
  connectivity and may store outputs as secrets.
- `container_created` — after Terraform provisions, before Ansible.
- `on_install` — after Ansible succeeds; used for cross-module coordination.
- `on_uninstall` — during removal; cleans up cross-module state.
- `health_check` — verifies the module is operational.

Modules SHALL also be able to declare **capability function hooks** — keyed by
function name with `inputs` and `outputs` — invoked by other modules via
cross-module calls. Hooks run under a configurable total timeout (default 60s) and
an idle timeout (30s with no output), extended in debug mode, and SHALL be
invocable in isolation for testing.

#### Scenario: on_install coordinates across modules

- **WHEN** a module's Ansible deployment completes successfully
- **THEN** celilo SHALL run its `on_install` hook, through which it can call
  provider capabilities (e.g. expose firewall ports, register a DNS record)

#### Scenario: Idle hook is terminated

- **WHEN** a hook produces no output for longer than the idle timeout
- **THEN** celilo SHALL terminate it rather than hang indefinitely

### Requirement: Health checks verify deployment, not ongoing monitoring

Celilo SHALL run a module's `health_check` hook once after deployment to confirm
the module is operational, and on demand via the CLI. Continuous monitoring and
alerting are out of scope for celilo and are delegated to a monitoring stack; the
health check's role is to verify successful deployment.

#### Scenario: Post-deploy health verification

- **WHEN** deployment of a module with a `health_check` hook completes
- **THEN** celilo SHALL run the health check once and report structured
  pass/warn/fail results

#### Scenario: On-demand re-check

- **WHEN** an operator runs the health-check hook via the CLI
- **THEN** celilo SHALL execute it and report current results without setting up
  ongoing monitoring

### Requirement: Secret sourcing and encryption at rest

A module SHALL declare its secrets in a secrets schema, each marked as
`user_provided` (prompted for and stored) or `generated` (celilo generates a value
of the declared format, e.g. a WireGuard key or random base64/hex). All secrets —
user-provided and generated — SHALL be encrypted at rest. Non-secret user
configuration SHALL be stored in plaintext in the installation record; secrets
SHALL NOT be.

#### Scenario: Generated secret is created and encrypted

- **WHEN** a module declares a secret with `source: generated`
- **THEN** celilo SHALL generate a value of the declared format and store it
  encrypted, without prompting the operator

#### Scenario: User-provided secret is collected and encrypted

- **WHEN** a module declares a secret with `source: user_provided`
- **THEN** celilo SHALL collect the value and store it encrypted, never in the
  plaintext configuration record

### Requirement: Terraform secret injection via environment

Generated Terraform files SHALL contain no plaintext secrets. Secrets SHALL be
declared as `sensitive` Terraform variables and supplied at execution time as
`TF_VAR_*` environment variables, so that the generated `.tf` and `.tfvars` remain
secret-free (supporting the "ejector button" where an operator manages the files
directly).

#### Scenario: Secrets never written to Terraform files

- **WHEN** celilo generates and applies Terraform for a module with secrets
- **THEN** the generated files SHALL reference the secrets only as variables, and
  the values SHALL be passed as `TF_VAR_*` environment variables at apply time

### Requirement: Ansible inventory generation and runtime resolution

For Ansible, celilo SHALL generate a standard inventory (`hosts.ini`, per-host
`host_vars/<hostname>.yml`, `group_vars/all.yml`, and a Vault-encrypted
`secrets.yml`) with all cross-module references and system values resolved to
concrete values, then let Ansible resolve `{{ variable }}` references at runtime via
Jinja2. Module templates (`.yml`/`.j2`) SHALL be copied as-is without celilo
variable resolution and SHALL use Ansible syntax, not celilo `$self:` syntax. This
inventory path SHALL support arrays, objects, and nested structures, which celilo's
own primitive resolver does not.

#### Scenario: Complex data flows through host_vars

- **WHEN** a module's configuration includes an array or nested object
- **THEN** celilo SHALL emit it into the generated inventory and Ansible SHALL
  resolve it at runtime, rather than celilo attempting to inline it

#### Scenario: Ansible secrets are vault-encrypted

- **WHEN** celilo generates the Ansible inventory for a module with secrets
- **THEN** the secrets SHALL be written to an Ansible-Vault-encrypted `secrets.yml`,
  decrypted by Ansible at runtime

### Requirement: Data storage locations

Celilo SHALL store persistent module metadata, installation state, resolved
variables, encrypted secrets, capabilities, and history in its database, and module
files and the master key on the filesystem at platform-specific default locations
(FHS paths on Linux, Application Support on macOS, a local directory in
development). `CELILO_DATA_DIR`, `CELILO_MASTER_KEY_PATH`, and a development-mode
flag SHALL override these defaults.

#### Scenario: Data directory override is honored

- **WHEN** `CELILO_DATA_DIR` is set
- **THEN** celilo SHALL store module files under that directory instead of the
  platform default
