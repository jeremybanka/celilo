## ADDED Requirements

### Requirement: Bootstrap provisions Celilo onto an existing host via Ansible

The system SHALL provide an Ansible playbook, run from the operator's machine, that
provisions a Celilo management server onto an **already-running** Ubuntu or macOS host
(NOT creating the host, Proxmox networks/VLANs, an LXC, firewall rules, or TLS — out of
scope; Proxmox access uses an API key). It SHALL install dependencies + Celilo, init the
SQLite DB, generate secrets + admin user, install a systemd service, and serve the UI over HTTP.

#### Scenario: Fresh provision of an existing host

- **WHEN** the operator runs the bootstrap playbook against an existing, reachable Ubuntu host
- **THEN** the playbook SHALL install dependencies, install Celilo, initialize the database, generate secrets, create the admin, and start the systemd service
- **AND** the management UI SHALL answer over HTTP

#### Scenario: No infrastructure provisioning

- **WHEN** the bootstrap playbook runs
- **THEN** it SHALL NOT create Proxmox networks, VLANs, an LXC container, firewall rules, or TLS certificates

### Requirement: Bootstrap is idempotent and reports credentials once

The playbook SHALL be safe to re-run: already-complete steps SHALL be skipped, no destructive
change SHALL occur on re-run, and no duplicate admin SHALL be created. On a successful first
provision it SHALL print the management URL, one-time admin credentials, and next steps.

#### Scenario: Re-run after partial failure

- **WHEN** the playbook is re-run after a partial or complete prior run
- **THEN** completed steps SHALL be skipped and the run SHALL make no destructive change
- **AND** the admin user SHALL NOT be duplicated

#### Scenario: One-time credential display

- **WHEN** the first successful provision completes
- **THEN** the management URL and one-time admin credentials SHALL be displayed
- **AND** SHALL NOT be re-displayed on subsequent re-runs
