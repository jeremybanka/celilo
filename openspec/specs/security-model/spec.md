# Security Model

## Purpose

Celilo's security model protects the fleet through defense in depth: module
isolation, cryptographic integrity verification of module packages, encryption
of secrets at rest and in transit, network segmentation by zone, deny-by-default
authorization, and audit logging. The governing principles are least privilege,
fail-secure (deny when in doubt), and auditability of every security-relevant
action.

## Requirements

### Requirement: Module isolation

Each module deployment SHALL run in its own LXC container with a separate
filesystem namespace, a separate network namespace, resource limits (CPU,
memory, disk), and no direct access to the host filesystem. Module API services
that run on the management server SHALL be isolated per module via separate
system users and restricted filesystem permissions.

#### Scenario: Module runs in an isolated container

- **WHEN** a module is deployed to a container
- **THEN** it SHALL execute in an LXC container with its own filesystem and
  network namespaces and enforced resource limits
- **AND** it SHALL NOT have direct access to the management server's host
  filesystem

### Requirement: Code execution boundaries

Celilo SHALL restrict where module-supplied code may execute. Module code MAY
run in target containers (via Ansible) and in build scripts on the management
server during the generation phase. Module code SHALL NOT run on the management
server outside of build scripts and module API services.

#### Scenario: Module code executes only in permitted locations

- **WHEN** a module's code runs
- **THEN** it SHALL run either inside a target container via Ansible or as a
  build script during generation on the management server
- **AND** arbitrary module code SHALL NOT execute on the management server
  outside those contexts

### Requirement: Module package signing

When a module package (`.netapp`) is built with `celilo module build`, Celilo
SHALL compute xxHash64 checksums for every file, sign the checksums JSON with
HMAC-SHA256 using the master key, and include the module files, `checksums.json`,
and `signature.sig` in the package.

#### Scenario: Building a package produces a signed manifest of checksums

- **WHEN** an author runs `celilo module build`
- **THEN** the resulting package SHALL contain the module files, a
  `checksums.json` of per-file xxHash64 checksums, and an HMAC-SHA256
  `signature.sig` over those checksums

### Requirement: Module package verification on import

On import, Celilo SHALL verify the package signature BEFORE parsing checksums,
then verify every file against its checksum, and SHALL reject any file present
in the package but absent from checksums. Verified checksums and signature SHALL
be stored in the `module_integrity` table. Verification SHALL fail fast on any
signature mismatch.

#### Scenario: Tampered checksums are rejected

- **WHEN** a package is imported whose `checksums.json` has been modified after
  signing
- **THEN** signature verification SHALL fail and the import SHALL be rejected
  before any checksum is trusted

#### Scenario: Extra files are rejected

- **WHEN** an imported package contains a file that is not listed in
  `checksums.json`
- **THEN** Celilo SHALL reject the import

### Requirement: Runtime integrity auditing

Celilo SHALL provide `celilo module audit <module-id>` to detect drift between a
package-imported module's stored checksums and the files on disk, reporting
modified files, missing files, and extra files. Auditing applies only to
package-imported modules, not directory imports.

#### Scenario: Audit detects a modified file

- **WHEN** an operator runs `celilo module audit <module-id>` and a file on disk
  no longer matches its stored checksum
- **THEN** Celilo SHALL report that file as modified

### Requirement: Master key management

Celilo SHALL use a single 256-bit master key for both HMAC-SHA256 package signing
and encryption of secrets at rest. The master key SHALL be stored in a
platform-specific secure location (Linux `/var/lib/celilo/master.key`, macOS
`~/Library/Application Support/celilo/master.key`), overridable via the
`CELILO_MASTER_KEY_PATH` environment variable, and SHALL be generated
automatically on first run if absent. The master key file is the single security
boundary: read access to it grants the ability to verify packages, decrypt
database secrets, and derive the Ansible Vault password.

#### Scenario: Master key auto-generated on first run

- **WHEN** Celilo starts and no master key exists at the configured location
- **THEN** it SHALL generate and store a new master key with restrictive
  permissions

### Requirement: Secrets encryption at rest

Celilo SHALL encrypt secret values at rest using AES-256-GCM (authenticated
encryption) with a unique IV per secret and additional authenticated data (AAD)
binding the ciphertext to its owning `module_id` and key name. Non-sensitive data
MAY be stored as plaintext; secret values SHALL NOT.

#### Scenario: A stored secret is encrypted and bound to its identity

- **WHEN** a module secret is written to the database
- **THEN** its value SHALL be AES-256-GCM encrypted with a unique IV and AAD of
  `module_id:key`, so that tampering or reuse under a different identity is
  detected on decryption

### Requirement: Two-layer secret encryption for generated Ansible

In addition to database encryption, Celilo SHALL encrypt secrets in generated
Ansible configurations with Ansible Vault (AES-256). The vault password SHALL be
derived deterministically from the master key (SHA-256 over the literal
`ansible-vault:` followed by the master key bytes) so no interactive password
prompt is needed and the password is recoverable from a master-key backup.

#### Scenario: Generated Ansible secrets are vault-encrypted

- **WHEN** Celilo generates an Ansible `secrets.yml`
- **THEN** the file SHALL be Ansible Vault encrypted using a password derived
  from the master key
- **AND** the same master key SHALL always derive the same vault password

### Requirement: No plaintext secrets in generated files

Celilo SHALL never write plaintext secrets into any generated file. Generated
Ansible SHALL reference variables (`{{ var }}`) resolved at runtime from the
vault-encrypted `secrets.yml`. Generated Terraform SHALL reference variables
(`var.name`) whose sensitive values are injected at runtime via `TF_VAR_*`
environment variables rather than written to `.tf` or `.tfvars` files.

#### Scenario: Terraform secrets come from environment, not files

- **WHEN** Celilo runs Terraform for a module that needs a secret
- **THEN** the secret SHALL be supplied through a `TF_VAR_*` environment variable
  and SHALL NOT appear in any generated `.tf` or `.tfvars` file

#### Scenario: Ansible secrets come from the vault file, not the playbook

- **WHEN** Celilo generates an Ansible playbook that uses a secret
- **THEN** the playbook SHALL reference the secret as a variable and the value
  SHALL live only in the vault-encrypted `secrets.yml`

### Requirement: Secrets in transit

Secrets moving between Celilo and target containers SHALL travel over SSH
(SSH-key authenticated) and be passed to Ansible as environment variables rather
than written to disk on the management server. Communication between module API
services and external services SHALL use HTTPS with TLS certificate validation.

#### Scenario: Secrets reach a container without touching management disk

- **WHEN** Celilo deploys a secret-bearing configuration to a container
- **THEN** the secret SHALL be delivered over SSH as an environment variable and
  SHALL NOT be written to the management server's filesystem

### Requirement: Network segmentation by zone

Celilo SHALL segment the network into zones (`internal` / `dmz` / `app` /
`secure` / `secure-mgmt` / `external`). The management server resides in the
`secure-mgmt` control-plane zone, or equally in the `internal` placement zone,
and has routes to all zones, but containers SHALL NOT be able to
initiate connections to the management server (only response traffic is allowed).
Cross-zone traffic SHALL require an explicit firewall rule; hosts within the same
zone MAY communicate. Concrete subnets for each zone are operator configuration
and SHALL NOT be pinned to a zone role.

#### Scenario: Containers cannot dial the management server

- **WHEN** a container in any zone attempts to initiate a connection to the
  management server
- **THEN** the firewall SHALL block it, permitting only response traffic to
  connections the management server initiated

#### Scenario: Cross-zone traffic requires an explicit rule

- **WHEN** a host in one zone attempts to reach a host in a different zone
- **THEN** the connection SHALL be permitted only if an explicit firewall rule
  allows that flow

#### Scenario: A private downstream uplink does not bypass zone isolation

- **WHEN** a segmented data-plane zone reaches the internet through a downstream
  firewall whose egress interface also sits on a private uplink network
- **THEN** the firewall SHALL permit internet-bound egress without granting that
  zone permission to initiate connections to hosts on the private uplink network
- **AND** return traffic for connections initiated by an explicitly trusted
  source SHALL remain permitted
- **AND** granting a segmented zone access to the private uplink network SHALL
  require explicitly registering that zone subnet as trusted

### Requirement: Audit logging of security events

Celilo SHALL record security-relevant actions — user login/logout, failed
authentication, module install/uninstall, configuration changes, secret access,
cross-module calls, and privilege escalations — to an append-only `audit_logs`
store with timestamp, actor, action, resource type/id, details, and source
address. Logs SHALL be immutable and retained for at least 90 days by default.

#### Scenario: A secret access is logged immutably

- **WHEN** a security-relevant action such as accessing a secret occurs
- **THEN** Celilo SHALL append an audit record capturing who, what, which
  resource, and when, and that record SHALL NOT be mutable after the fact

### Requirement: Authentication and single admin role

Celilo SHALL bootstrap with an initial administrator account and, once an
identity provider (Authentik) is installed, SHALL authenticate via OIDC — Celilo
registers itself as an OIDC application, creates the operator's user and a
`celilo` group, and thereafter validates the operator's token. Authorization
SHALL use a single `Admin` role; API access SHALL use API keys carrying the same
permissions as UI users.

#### Scenario: Auth transitions to OIDC after the IDP is installed

- **WHEN** an identity provider is installed and configured
- **THEN** Celilo SHALL authenticate operators via OIDC and validate their tokens
  against the provider, rather than a local password

### Requirement: Secure defaults

On bootstrap and module installation, Celilo SHALL apply secure defaults: no
default passwords in deployed services, module secrets randomly generated with
high entropy, and all external access requiring explicit configuration.
Authorization defaults SHALL be restrictive (deny when in doubt).

#### Scenario: Module install generates a random secret, never a default

- **WHEN** a module is installed that needs a secret
- **THEN** Celilo SHALL generate a high-entropy random value rather than seed a
  well-known default such as `admin/admin`
