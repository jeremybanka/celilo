# module-remote-primitives Specification

## Purpose

The typed primitives in `@celilo/capabilities` through which a module hook
reaches a remote system — `probe`, `probeHttp`, `converge`, `runAppCommand`,
`waitFor`, `tailLog`, `streamBackup` and peers. Hooks run on the management
machine and reach out; a hook SHALL NOT hand-build a raw `ssh` call, and SHALL
NOT depend on tooling being present on the target.

The foundational requirements for this capability (raw-SSH prohibition,
idempotent runtime writes, the gated escape hatch) are defined by the in-flight
change `unified-management-no-ssh` and merge in when it archives. The
requirements below govern the HTTP probe specifically.

## Requirements

### Requirement: An HTTP health probe SHALL NOT depend on the target's toolchain

A hook's HTTP health check SHALL be performed by the management server itself,
not by a command executed on the target system. It SHALL NOT require any binary
to be installed on the target.

This is the primitive-level contract that makes `module-health-checks`'s "Local
execution with SSH for remote checks" achievable: a check that reaches the
target by asking the target to check itself is a check that requires an agent on
the target, which that requirement rejects.

#### Scenario: The target has no HTTP client installed

- **WHEN** a hook probes an app on a system whose image ships no `curl` or `wget`
- **AND** the app is listening and answering
- **THEN** the probe SHALL report healthy

#### Scenario: A dead service is reported as unreachable

- **WHEN** a hook probes a port on which nothing is listening
- **THEN** the probe SHALL report unhealthy
- **AND** the result SHALL identify the failure as a connection failure

#### Scenario: A wrong status is distinguished from a connection failure

- **WHEN** the service answers with a status outside the accepted set
- **THEN** the probe SHALL report unhealthy
- **AND** the result SHALL identify the failure as a status mismatch, distinctly
  from a connection failure
- **AND** the detail SHALL name both the observed status and the accepted set

### Requirement: The HTTP probe SHALL own the address it checks

A hook SHALL express an HTTP probe as a port and a path on a named target
system. It SHALL NOT supply a URL, and the primitive SHALL construct the
address from the target's own address.

#### Scenario: The probe reaches the target, never the management server

- **WHEN** a hook probes port P and path R on system S
- **THEN** the request SHALL be issued to S's address on port P at path R

#### Scenario: A loopback or off-fleet address cannot be expressed

- **WHEN** a hook author writes an HTTP probe
- **THEN** the primitive SHALL offer no parameter by which a host, a loopback
  address, or an external URL can be named

### Requirement: A redirect SHALL be observed, not followed

An HTTP probe SHALL report the status the service itself returned.

#### Scenario: A service answering with a redirect

- **WHEN** the probed service answers 308 and the accepted set includes 308
- **THEN** the probe SHALL report healthy on the 308
- **AND** SHALL NOT follow the redirect and report on the destination's status
