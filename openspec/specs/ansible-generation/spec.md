# Ansible Generation

## Purpose

Celilo generates a complete, tool-native Ansible project (inventory, host_vars,
group_vars, vault-encrypted secrets, roles, and a playbook) for a module, then
lets Ansible perform variable resolution and secret decryption at playbook-run
time. Celilo orchestrates generation; it does not resolve every variable and
inject final values into templates. This lets modules express arrays, objects,
and secrets using Ansible's own systems and produces output that matches a
hand-written reference Ansible project.

## Requirements

### Requirement: Generate a complete Ansible project structure

For a module whose deployment uses Ansible, celilo SHALL generate a complete
Ansible project directory containing an inventory (`hosts.ini`,
`host_vars/<hostname>.yml`, `group_vars/all.yml`), a vault-encrypted
`secrets.yml`, one or more `roles/`, and a top-level `playbook.yml` that
references the inventory.

#### Scenario: Generation produces the full inventory tree

- **WHEN** a module is generated
- **THEN** celilo SHALL emit `inventory/hosts.ini`,
  `inventory/host_vars/<hostname>.yml`, `inventory/group_vars/all.yml`,
  `inventory/secrets.yml`, the module's `roles/`, and `playbook.yml`

### Requirement: Celilo generates, Ansible resolves

Celilo SHALL be responsible only for generating the inventory and variable
files from its own config, system config, and secrets. Ansible SHALL be
responsible for merging `group_vars` and `host_vars`, decrypting `secrets.yml`,
and rendering templates with Jinja2 at playbook-run time. Celilo SHALL NOT
pre-render final values into role templates.

#### Scenario: Variable values are resolved by Ansible at runtime

- **WHEN** a generated role template references a variable
- **THEN** the value SHALL be resolved by Ansible's Jinja2 engine at
  playbook-run time from the generated inventory, NOT baked in during celilo
  generation

### Requirement: Inventory file generation

Celilo SHALL generate `inventory/hosts.ini` in Ansible INI format from the
module manifest and configuration. Each host entry SHALL carry a host alias,
`ansible_host` (IP or hostname), an `ansible_user` (defaulting to `root`), and
its inventory group membership.

#### Scenario: A host is written into the inventory

- **WHEN** a module targets a host with a known alias and address
- **THEN** `hosts.ini` SHALL contain a group section listing that host alias
  with `ansible_host` set to its address and `ansible_user` set (default `root`)

### Requirement: Host variables generation

Celilo SHALL generate `inventory/host_vars/<hostname>.yml` from the module's
per-host configuration. Host variables SHALL support all YAML data types —
primitives, arrays, and nested objects — and keys SHALL follow the Ansible
underscore naming convention.

#### Scenario: Per-host config becomes host_vars YAML

- **WHEN** a module has host-specific configuration including arrays and objects
- **THEN** celilo SHALL write it to `host_vars/<hostname>.yml` as valid YAML
  preserving the array/object structure

### Requirement: Group variables generation

Celilo SHALL generate `inventory/group_vars/all.yml` from system-wide
configuration so that values shared across modules (e.g. DNS servers, gateway,
management server, and per-zone network CIDRs) are available to every host.
Concrete network address ranges SHALL come from operator configuration, not
from literals baked into celilo.

#### Scenario: System config becomes group_vars YAML

- **WHEN** a module is generated
- **THEN** `group_vars/all.yml` SHALL contain the system-wide variables, with any
  zone network CIDRs taken from operator configuration rather than hardcoded

### Requirement: Vault-encrypted secrets generation

Celilo SHALL generate `inventory/secrets.yml` from the module's celilo-managed
secrets, encrypted with Ansible Vault. Secrets SHALL NOT be written in plaintext
into host_vars, group_vars, or role templates; Ansible SHALL decrypt the vault
file at playbook-run time using the vault password.

#### Scenario: Secrets are emitted only as a vault file

- **WHEN** a module has celilo-managed secrets
- **THEN** those secrets SHALL appear only in the Ansible-Vault-encrypted
  `inventory/secrets.yml`, never in plaintext in any other generated file

### Requirement: Templates use Ansible-native syntax

Generated role tasks and templates SHALL use Ansible Jinja2 syntax
(`{{ variable_name }}`) and SHALL NOT use celilo variable syntax (`$self:`,
`$system:`, `$secret:`). All modules SHALL use this single approach.

#### Scenario: A template references a variable

- **WHEN** a role template needs a configured value
- **THEN** it SHALL reference it as `{{ variable_name }}` (Ansible), not as
  `$self:variable_name` or `$system:variable_name` (celilo)

### Requirement: File extension determines variable resolution

Celilo SHALL choose variable-resolution behavior by file extension: a `.tpl`
file has its celilo variables (`$self:`/`$system:`/`$secret:`) resolved by
celilo; `.yml`, `.yaml`, and `.j2` files are Ansible-native and SHALL be passed
through unchanged for Ansible to resolve `{{ variable }}`; `.tf` files are
resolved by Terraform. New modules SHALL prefer Ansible-native files over `.tpl`.

#### Scenario: An Ansible-native file is copied without celilo resolution

- **WHEN** a generated file has a `.yml`, `.yaml`, or `.j2` extension
- **THEN** celilo SHALL copy it as-is without resolving any variables
- **AND** Ansible SHALL resolve its `{{ variable }}` references at runtime

### Requirement: Host variables support complex data types

Host variable generation SHALL support arrays (including arrays of objects) and
nested objects in addition to primitives, serialized losslessly to YAML so that
Ansible templates can iterate and access nested properties (e.g.
`{% for record in zone_records %}{{ record.name }}{% endfor %}`).

#### Scenario: An array of objects survives into host_vars

- **WHEN** a module configures an array-of-objects value (e.g. DNS zone records)
- **THEN** the generated `host_vars/<hostname>.yml` SHALL contain that value as a
  YAML list of mappings that Ansible can loop over without transformation
