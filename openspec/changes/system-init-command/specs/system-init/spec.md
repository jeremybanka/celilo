## ADDED Requirements

### Requirement: Guided system initialization from base values

`celilo system init` SHALL collect only base configuration values (Proxmox connection,
one CIDR per zone, primary domain, admin email, DNS servers, SSH public key), apply
defaults for all other fields, and run derivation to compute dependent keys (e.g. each
zone gateway from its subnet). It SHALL present a summary of the base values entered and
the number of derived keys, and it SHALL leave the system able to run `module generate`
without missing-variable errors.

#### Scenario: Init produces a complete, usable configuration

- **WHEN** a user completes `celilo system init`
- **THEN** Celilo SHALL persist the base values, defaults, and derived keys
- **AND** a subsequent `module generate` SHALL NOT fail with missing system-variable errors

### Requirement: Non-interactive initialization for tests and automation

`celilo system init --accept-defaults` SHALL run with no prompts, apply all default
values, and warn which values must be updated before production use.

#### Scenario: Accept-defaults bootstraps without prompts

- **WHEN** a user runs `celilo system init --accept-defaults`
- **THEN** Celilo SHALL set every base and derived key from defaults without prompting
- **AND** SHALL warn that Proxmox credentials, API URL, and SSH key should be set before production

### Requirement: Secrets are encrypted and SSH keys auto-detected

Init SHALL encrypt collected secrets (e.g. the Proxmox root password) with the master
key, never storing them in plaintext, and SHALL auto-detect a local SSH public key
offering it as the default.

#### Scenario: SSH key auto-detected

- **WHEN** `~/.ssh/id_ed25519.pub` exists during init
- **THEN** Celilo SHALL offer it as the default SSH public key

#### Scenario: Re-initialization is guarded

- **WHEN** a user runs `system init` on an already-initialized system
- **THEN** Celilo SHALL warn and require confirmation before overwriting existing configuration
