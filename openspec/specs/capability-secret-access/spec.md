# Capability Secret Access

## Purpose

Some capabilities own sensitive data that another module must use — for example
the `dns_external` capability owns the TSIG secret that a `public_web` provider
(caddy) needs for DNS-01 ACME challenges. This capability lets a provider declare
its secrets and an allowlist of consumer capabilities that may read them, so the
secret has a single owner and single source of truth instead of being duplicated
into each consumer's own secret declarations.

## Requirements

### Requirement: Provider-owned capability secrets

A capability SHALL declare its sensitive data as secrets under
`provides.capabilities[].secrets`, each with a `name`, `type`, `description`, and
an optional `readable_by` allowlist of consumer capability names. The secret is
owned by the providing capability; consumers SHALL NOT redeclare their own copy
of the same secret. Non-secret capability metadata (IPs, ports, key names,
algorithms) SHALL remain in the capability's `data` block as plaintext JSON.

#### Scenario: DNS capability owns the TSIG secret

- **WHEN** the `dns_external` capability declares a `tsig` secret with
  `readable_by: ["public_web"]`
- **THEN** the TSIG secret SHALL be owned by `dns_external`, and a consumer such
  as caddy SHALL reference it rather than declaring its own `tsig_secret`

### Requirement: Allowlist-based access control

Access to a capability secret SHALL be granted automatically — with no user
prompt — when the consumer module provides a capability listed in the secret's
`readable_by` allowlist. Access decisions SHALL be deterministic and based on the
capabilities the consumer provides, not on module identity.

#### Scenario: Consumer providing an allowlisted capability is granted access

- **WHEN** caddy (which provides `public_web`) requires `dns_external.tsig` and
  `public_web` is in that secret's `readable_by` list
- **THEN** access SHALL be granted automatically without prompting the operator

### Requirement: Access validation at import

During module import, Celilo SHALL validate that every capability secret the
module references is readable by a capability the module provides. If no provided
capability matches the secret's `readable_by` allowlist, the import SHALL fail
immediately with an error naming the required secret, the capabilities the module
provides, and the capabilities the allowlist permits.

#### Scenario: Import fails when consumer lacks an allowlisted capability

- **WHEN** a module that provides only `monitoring` is imported and requires
  `dns_external.tsig`, whose `readable_by` is `["public_web"]`
- **THEN** the import SHALL fail with an error stating the module cannot access
  `tsig` and listing both the provided and the permitted capabilities

### Requirement: Capability registration during import

When a module providing capabilities is imported, Celilo SHALL register those
capabilities and their declared secrets. Each secret's value SHALL be prompted
from the operator or auto-generated, then encrypted and stored. Registration
SHALL resolve `$self:` references in the capability data schema against the
module's own configuration.

#### Scenario: Provider import registers and stores its secret

- **WHEN** dns-external is imported
- **THEN** Celilo SHALL register the `dns_external` capability, obtain the `tsig`
  secret value (prompted or auto-generated), and store it encrypted

### Requirement: Capability secret storage

Capability secrets SHALL be stored in a dedicated `capability_secrets` table,
separate from module secrets, keyed by `capability_id` with a unique
`(capability_id, name)` constraint and `ON DELETE CASCADE` from the capability.
Values SHALL be encrypted with AES-256-GCM (unique IV and authentication tag per
secret), the same infrastructure used for module and system secrets.

#### Scenario: Removing a capability removes its secrets

- **WHEN** the providing capability's row is deleted
- **THEN** its rows in `capability_secrets` SHALL be cascade-deleted

### Requirement: Capability variable syntax with secret auto-detection

Templates SHALL reference capability data and secrets with the same
`$capability:<name>.<path>` syntax. Celilo SHALL determine from the provider
manifest whether the referenced field is a secret. Non-secret fields SHALL
resolve freely; secret fields SHALL require access validation.

#### Scenario: Same syntax resolves secret and non-secret fields

- **WHEN** a template references `$capability:dns_external.server.ip.primary`
  (non-secret) and `$capability:dns_external.tsig` (secret)
- **THEN** the non-secret field SHALL resolve without permission checks and the
  secret field SHALL trigger an access check before resolving

### Requirement: Secret resolution during generation

When resolving a `$capability:` field that is marked secret, Celilo SHALL first
verify the consuming module has allowlisted access; if access is denied it SHALL
fail resolution with an error, and if granted it SHALL decrypt the value from
`capability_secrets` and return the plaintext for template generation. Secrets
SHALL be decrypted only during generation and SHALL be re-encrypted (via Ansible
Vault) in generated output, never written as plaintext to generated files.

#### Scenario: Unauthorized secret reference fails generation

- **WHEN** a module without allowlisted access references a secret capability
  field during generation
- **THEN** resolution SHALL fail with an error that the module lacks access to
  that secret

#### Scenario: Authorized secret is decrypted for generation only

- **WHEN** an authorized module references a secret capability field during
  generation
- **THEN** Celilo SHALL decrypt the value for template resolution and the
  generated output SHALL carry it only in Ansible Vault-encrypted form

### Requirement: Auto-generate secrets flag

Celilo SHALL support `celilo module import --auto-generate-secrets`, which skips
interactive prompts and auto-generates every declared secret that supports
generation (e.g. TSIG keys, passwords), enabling non-interactive/CI workflows.

#### Scenario: Non-interactive import auto-generates secrets

- **WHEN** a provider module is imported with `--auto-generate-secrets`
- **THEN** its declared secrets SHALL be auto-generated and stored without
  prompting the operator

### Requirement: Anti-spoofing of allowlisted capabilities

Because access is keyed on provided capabilities, Celilo SHALL prevent a
malicious module from claiming a well-known capability solely to reach a secret.
Well-known capabilities SHALL be enforced by Celilo and their zone requirements
validated, so a claim such as `public_web` is constrained by its required zone.

#### Scenario: Spoofed capability claim is constrained by zone enforcement

- **WHEN** a module falsely declares it provides a well-known capability to gain
  secret access
- **THEN** Celilo's well-known capability and zone-requirement enforcement SHALL
  constrain the claim (e.g. `public_web` must be placed in the `dmz` zone)
