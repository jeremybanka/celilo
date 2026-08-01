## ADDED Requirements

### Requirement: A deployed module's behaviour is observable without shell access

The system SHALL provide a read-only way to observe any deployed module's recent
daemon logs, and what a transport module returns, without requiring SSH to the
host that runs it.

This SHALL be general to all modules rather than specific to one. The gap it
closes — a module's daemon knows something celilo cannot report — is not unique
to any single module.

This exists because the decisive evidence in the inbound-delivery investigation
(#501) was a daemon log line — `Received sync sent message` — proving the
transport had received a message celilo never saw. That evidence was reachable
only by SSH, so the contradiction between "the daemon got it" and "celilo has
nothing" could not be established through celilo at all.

The surface SHALL be read-only: it observes, and SHALL NOT reconfigure the
transport, send messages, or consume inbound messages that the collection path
would otherwise receive.

#### Scenario: Daemon logs are readable through celilo

- **WHEN** an operator asks for any deployed module's recent daemon logs
- **THEN** the logs are returned without the operator needing shell access to
  the transport host

#### Scenario: Diagnostics do not steal inbound messages

- **WHEN** a diagnostic observation runs while a reply is pending collection
- **THEN** the reply is still delivered to the normal collection path

#### Scenario: Diagnostics cannot change the transport

- **WHEN** a diagnostic operation is invoked
- **THEN** no transport configuration is modified and no message is sent

#### Scenario: The surface is not transport-specific

- **WHEN** a module that is not a notification transport goes quiet
- **THEN** the same diagnostic surface returns its daemon logs
