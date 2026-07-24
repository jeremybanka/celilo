## Why

Celilo needs a defined path from nothing to a running management server ready to install
modules. Today that setup is manual and undocumented as a repeatable process.

The design doc explored three approaches; the operator's inline decisions narrow the scope
sharply, and the doc is explicitly **low-priority/deferred** ("we have a working management
server"). This change captures the agreed minimal scope so it's ready when picked up — not the
full blank-slate vision.

Agreed scope (per the doc's resolved comments):

- **Option A — an Ansible playbook** run from the operator's own machine. Simple, proven, low
  effort for this phase.
- The management server is **not** a Proxmox LXC and is not provisioned by celilo. It runs on
  an **existing Ubuntu (or macOS) host that is already up**. The bootstrap configures that
  host; it does not create it.
- Proxmox access stays as an **API key** (unchanged).

Explicitly **out of scope** (deferred to a later phase):

- Proxmox network/VLAN creation and inter-zone routing — deferred; the hosts already exist.
- Firewall rules — owned by a firewall module, not a setup step.
- HTTPS/TLS and privileged ports — the server is plain **HTTP** served by Bun (not
  port 80/443); TLS comes later.
- Creating the management-server LXC and installing base software from scratch — deferred; on
  the target host the software is assumed present or installed by the playbook's dependency step.

## What Changes

- Add an Ansible bootstrap playbook (run from the operator's machine) that provisions Celilo
  onto an already-running Ubuntu/macOS host.
- The playbook: installs runtime dependencies, installs the Celilo application, initializes the
  SQLite database, generates the server secret (`CELILO_SECRET_KEY`) and an admin password,
  creates the initial admin, installs a systemd service, and serves the UI over HTTP.
- On completion it prints the management URL, one-time admin credentials, and next steps.
- The playbook is idempotent — re-running it after a partial failure is safe.

## Capabilities

### New Capabilities
- `bootstrap-provisioning`: the Ansible-playbook path that provisions a Celilo management
  server onto an existing host.

### Modified Capabilities
<!-- none -->

## Impact

- New `bootstrap/` Ansible playbook + inventory (no celilo backend code changes required for the base path).
- No Proxmox network/LXC/firewall/TLS automation in this change (deferred).
- Docs: a getting-started section describing the playbook run and the one-time credential output.
