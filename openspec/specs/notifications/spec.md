# notifications Specification

## Purpose
TBD - created by archiving change add-alerting. Update Purpose after archive.
## Requirements
### Requirement: Notification transports are modules providing a capability

The system SHALL define a `notification` capability that modules provide. A
transport SHALL NOT require a dedicated service registry; both self-hosted
transports (which need a system) and credential-only transports (which do not)
are expressed as ordinary modules.

The capability SHALL expose an outbound `send` function and an OPTIONAL inbound
`receive` function. A transport that does not implement `receive` is
unidirectional.

#### Scenario: Self-hosted transport

- **WHEN** a module that hosts a messaging daemon declares
  `provides.capabilities` including `notification`
- **THEN** the system treats it as an available transport once deployed
- **AND** its credentials are stored as ordinary module secrets

#### Scenario: Credential-only transport

- **WHEN** a module declaring the `notification` capability requires no system
- **THEN** it is usable as a transport without being deployed to a host

#### Scenario: Unidirectional transport cannot acknowledge

- **GIVEN** a transport that does not implement `receive`
- **WHEN** an alert is delivered to a route on that transport
- **THEN** the delivery carries no reply token
- **AND** escalation past that step proceeds as if unacknowledged

### Requirement: People are recorded independently of transports

The system SHALL record people as first-class entities carrying at minimum a
name, timezone, and quiet-hours window. A person SHALL exist independently of
any transport or module.

#### Scenario: Person is created before any transport

- **WHEN** the operator adds a person
- **THEN** that person exists and may be listed
- **AND** no transport module is required

#### Scenario: People are referenced by name

- **WHEN** the operator manages people from the CLI
- **THEN** people are addressed by human-readable name
- **AND** no UUID is shown

### Requirement: Routes bind a person to an address on a transport

The system SHALL model a route as a person's address on a transport, together
with the policy for using it: a severity floor, whether it can acknowledge, and
whether it is enabled.

Recipient addresses SHALL be stored on routes, never in transport module
configuration, so that adding or changing a recipient never requires redeploying
a module.

#### Scenario: Adding a recipient requires no redeploy

- **WHEN** the operator adds a route for a new person on an already-deployed
  transport
- **THEN** notifications reach that person
- **AND** the transport module is not redeployed

#### Scenario: One person has several routes

- **WHEN** a person has routes on two different transports
- **THEN** each route is independently addressable by escalation policies

#### Scenario: Severity floor filters delivery

- **GIVEN** a route with a severity floor of `critical`
- **WHEN** an alert of lower severity would be delivered to it
- **THEN** no notification is sent to that route

### Requirement: Escalation policies are named and reusable

The system SHALL support named escalation policies composed of ordered steps.
Each step SHALL name a route and a delay measured from the point at which
escalation begins. A policy SHALL be referenceable by many monitors.

Steps reference routes rather than people, because reaching a person is ambiguous
about which transport to use.

#### Scenario: Policy is reused across monitors

- **WHEN** several monitors reference the same escalation policy
- **THEN** editing the policy changes escalation for all of them

#### Scenario: Steps run in order

- **GIVEN** a policy with steps at 0, 10, and 30 minutes
- **WHEN** an alert using that policy remains unacknowledged
- **THEN** the routes are notified in that order at those offsets

### Requirement: Outbound notifications carry a per-delivery reply token

Every outbound notification to a route on a bidirectional transport SHALL carry
a reply token. Tokens SHALL be recorded per delivery — not per alert — so that an
inbound reply identifies both what is being answered and which route answered it.

#### Scenario: Token identifies the responder

- **GIVEN** an alert delivered to two routes belonging to different people
- **WHEN** a reply arrives bearing one of the tokens
- **THEN** the system attributes the action to that route's person

#### Scenario: Token expires

- **WHEN** a reply arrives bearing a token that has expired
- **THEN** the action is refused
- **AND** the sender is told the item is no longer open

### Requirement: Inbound messages are collected by polling the transport

The system SHALL collect inbound messages by calling `receive` on each
bidirectional transport from the long-running management process, at an interval
short enough for interactive acknowledgement. Transports SHALL NOT be required to
call into the management server, and no public inbound endpoint SHALL be
required.

Each inbound message SHALL be emitted onto the event bus so downstream handling
is ordinary subscriber logic.

#### Scenario: Acknowledgement is collected promptly

- **WHEN** a person replies to an alert notification
- **THEN** the reply is collected and acted on within the polling interval

#### Scenario: No public ingress is required

- **WHEN** a bidirectional transport is configured
- **THEN** no publicly reachable HTTP endpoint, DNS record, or certificate is
  required for inbound replies to work

#### Scenario: Poller restart does not lose position

- **WHEN** the polling process restarts
- **THEN** collection resumes from the persisted cursor

#### Scenario: Repeated processing is harmless

- **WHEN** the same inbound message is processed more than once
- **THEN** the resulting action is idempotent and no duplicate side effect occurs

### Requirement: Inbound replies are authenticated by token and sender

The system SHALL accept an inbound action only when the supplied token is valid
and unexpired AND the sending address matches the route to which that token was
issued. Messages from unrecognized senders SHALL be discarded and logged without
a reply.

Not replying to unknown senders avoids confirming that the address is live.

#### Scenario: Valid token from the correct sender

- **WHEN** a reply bearing a valid token arrives from the address the token was
  issued to
- **THEN** the action is performed

#### Scenario: Valid token from a different sender

- **WHEN** a reply bearing a valid token arrives from an address other than the
  one it was issued to
- **THEN** the action is refused

#### Scenario: Message from an unknown sender

- **WHEN** a message arrives from an address matching no route
- **THEN** it is discarded and logged
- **AND** no reply is sent

### Requirement: Bare acknowledgement is the supported inbound action

The system SHALL support acknowledging an alert by replying with its token. When
exactly one alert is outstanding for the replying person, a bare acknowledgement
without a token SHALL be accepted.

#### Scenario: Acknowledge by token

- **WHEN** a person replies with a valid token
- **THEN** the corresponding alert is acknowledged and escalation stops

#### Scenario: Acknowledge without a token when unambiguous

- **GIVEN** exactly one alert is outstanding for a person
- **WHEN** that person replies with a bare acknowledgement
- **THEN** that alert is acknowledged

#### Scenario: Bare acknowledgement when ambiguous

- **GIVEN** more than one alert is outstanding for a person
- **WHEN** that person replies with a bare acknowledgement
- **THEN** the system asks which alert is meant and takes no action

### Requirement: Interview questions are answerable over a bidirectional transport

A bidirectional transport SHALL be usable as an interview responder. An
interview question raised on the event bus SHALL be deliverable to a route, and
an inbound reply bearing the corresponding token SHALL be published as the reply
to that question.

Alert acknowledgement and interview answering SHALL share the same outbound path,
delivery-token record, and inbound path, differing only in what the token refers
to.

#### Scenario: Deploy question answered remotely

- **GIVEN** a deploy is waiting on an interview question with no interactive
  terminal attached
- **WHEN** the question is delivered to a route and answered
- **THEN** the reply is published for the waiting deploy
- **AND** the deploy continues

#### Scenario: Same token mechanism serves both

- **WHEN** both an alert notification and an interview question are outstanding
  for one person
- **THEN** each carries its own token
- **AND** replying to one does not affect the other

### Requirement: Quiet hours defer delivery of all severities

The system SHALL defer notification to a person's routes during that person's
quiet hours, regardless of severity. Deferred notifications SHALL be delivered
when the window ends, and SHALL NOT be dropped.

Escalation steps SHALL continue to advance on schedule during quiet hours; only
delivery is deferred, so no step is skipped.

An escalation policy MAY be marked to bypass quiet hours.

#### Scenario: Critical alert during quiet hours

- **WHEN** a critical alert would notify a person inside their quiet-hours window
- **THEN** the notification is deferred to the end of the window

#### Scenario: Deferred alert resolves before the window ends

- **GIVEN** a notification was deferred by quiet hours
- **WHEN** the alert resolves before the window ends
- **THEN** neither the notification nor an all-clear is delivered

#### Scenario: Escalation advances while deferred

- **GIVEN** a policy with steps at 0, 10, and 30 minutes
- **WHEN** an alert fires inside a quiet-hours window and remains unacknowledged
- **THEN** the steps advance on schedule
- **AND** their notifications are delivered when the window ends

#### Scenario: Policy bypasses quiet hours

- **GIVEN** an escalation policy marked to bypass quiet hours
- **WHEN** an alert using that policy notifies during a quiet-hours window
- **THEN** the notification is delivered immediately

### Requirement: Transport identity state is backed up

A transport module that holds registration or identity state SHALL include that
state in its backup hook. Loss of this state invalidates the transport's identity
and requires re-enrolment.

#### Scenario: Transport state is captured in a backup

- **WHEN** a backup runs for a transport module holding registration state
- **THEN** that state is included in the backup

#### Scenario: Transport is restored

- **WHEN** a transport module is restored from a backup
- **THEN** it resumes sending and receiving without re-enrolment

