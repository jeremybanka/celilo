# celilo-mcp Specification

## Purpose
TBD - created by archiving change celilo-mcp-service. Update Purpose after archive.
## Requirements
### Requirement: Tool surface fetched live from the connected server

The MCP server SHALL fetch celilo's command registry from the connected celilo-mgr at
runtime (via `celilo commands --json` over the remote API) and generate its tool surface
from what it fetched — never from a compiled-in copy. A newer celilo-mgr version SHALL
therefore expose its new commands with zero MCP-server update. A generic validated
`celilo_run` tool SHALL guarantee reachability of anything not modelled specially.

#### Scenario: Version growth surfaces new commands

- **WHEN** celilo-mgr is upgraded to a version with a new command group
- **THEN** the MCP SHALL fetch the updated registry and generate tools for the new group
  without any change to the MCP server

#### Scenario: Coverage gate

- **WHEN** the fetched registry is turned into tools
- **THEN** a coverage test SHALL assert every registry leaf maps to a generated tool

### Requirement: Auto-detect gates tool groups by configured state

Surfaced tool groups SHALL be derived from the server's actual configured state: a group
whose precondition is unmet (no Proxmox service → no `celilo_proxmox_*`) SHALL stay hidden.
When the configured set changes, the MCP SHALL re-detect and emit
`notifications/tools/list_changed` so a live session updates without reconnecting.

#### Scenario: Group unlocked when its service is added

- **WHEN** an operator configures a Proxmox service on celilo-mgr
- **THEN** on re-detect the `celilo_proxmox_*` group SHALL surface
- **AND** the client SHALL be notified via `notifications/tools/list_changed`

#### Scenario: Group hidden without its service

- **WHEN** no Digital Ocean service is configured
- **THEN** the DO tool group SHALL NOT be surfaced

### Requirement: Dual read-only / read-write principals

The MCP SHALL enroll two principals landing on `celilo-api@<server>`: a read-only principal
for every read tool, resource, and composite assessment, and a read-write principal for
every mutating tool. Each tool SHALL be tagged read or write and route through the matching
key. Keys SHALL be generated client-side (private key never leaving the MCP host); the MCP
SHALL NOT self-authorize — grants are minted server-side by an operator.

#### Scenario: Read tool routes through the RO key

- **WHEN** a read-tagged tool runs
- **THEN** the MCP SHALL drive it through the read-only principal

#### Scenario: Write attempted on the RO path is denied

- **WHEN** a mutation is attempted through the read-only principal
- **THEN** the server's deny-by-default authz SHALL reject it (exit 126)

### Requirement: Two-item configuration

The MCP SHALL require exactly two configuration items — `server` (host/IP or an
`~/.ssh/config` alias) and `defaultUser`. Non-standard port, IdentityFile, or ProxyJump
SHALL be expressed once in `~/.ssh/config` under the aliased `Host` block; no third MCP
setting SHALL be required.

#### Scenario: SSH options via config alias

- **WHEN** the server needs a non-standard port or ProxyJump
- **THEN** it SHALL be set in `~/.ssh/config` and `server` SHALL name that alias

### Requirement: Composite read tools give quick assessments

The MCP SHALL provide composite read-only tools (`celilo_assess_module <id>`,
`celilo_fleet_status`) built on `celilo audit --json`, correlating status, capability
resolution, recent events, and health into a structured verdict. The correlation logic
SHALL live in a testable orchestrator, not the tool body (thin adapter), and route through
the read-only principal.

#### Scenario: Assess a module

- **WHEN** `celilo_assess_module <id>` is called
- **THEN** it SHALL return a structured verdict correlating status, capability
  provides/requires satisfaction, recent deploy events, and health
- **AND** SHALL route through the read-only principal

