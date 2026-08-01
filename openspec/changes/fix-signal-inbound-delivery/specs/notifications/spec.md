## MODIFIED Requirements

### Requirement: Inbound messages are collected by polling the transport

The system SHALL collect inbound messages by calling `receive` on each
bidirectional transport from the long-running management process, at an interval
short enough for interactive acknowledgement. Transports SHALL NOT be required to
call into the management server, and no public inbound endpoint SHALL be
required.

A transport SHALL NOT be treated as pollable unless inbound messages are
retained until celilo collects them. Where the transport's own daemon would
consume messages on arrival and deliver them only to a live subscriber, the
system SHALL configure that daemon to retain them instead, so that collection
depends on a durable queue rather than on celilo happening to be listening at
the moment of arrival. Collection SHALL run in a process whose lifetime is
compatible with the retention mechanism the transport actually provides.

Each inbound message SHALL be emitted onto the event bus so downstream handling
is ordinary subscriber logic. This SHALL happen before the message is
interpreted, and SHALL happen for every message received — including one that
matches no route, carries no recognised token, or comes from an unknown sender.
The event bus is the system of record for inbound messages; a count in a poll
report is not a record.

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

#### Scenario: Messages survive celilo being down

- **WHEN** a person replies while the management process is stopped
- **THEN** the reply is still collected once the process returns, because the
  transport retained it rather than discarding it on arrival

#### Scenario: Every inbound message is on the bus

- **WHEN** any message is received from a transport, including one matching no
  route and carrying no valid token
- **THEN** an inbound event recording the sender, body, and receipt time is
  emitted before the message is interpreted, and is visible in the event log

## ADDED Requirements

### Requirement: An unreadable transport is distinguishable from a quiet one

The system SHALL report a transport it could not read distinctly from a
transport that had nothing to report. A failure to collect SHALL NOT be
represented solely as an absence of messages, and the reason SHALL reach the
operator rather than being discarded.

A transport that provides no inbound capability at all is unidirectional and
SHALL NOT be reported as a failure — that is the transport working as designed.

#### Scenario: A broken transport says so

- **WHEN** collection from a transport raises an error
- **THEN** the poll reports that transport as unreadable, names it, and gives
  the reason

#### Scenario: A quiet transport is not an error

- **WHEN** collection succeeds and there are no new messages
- **THEN** the poll reports no failures

#### Scenario: The two are not told apart by message count alone

- **WHEN** a broken transport and a quiet transport are each polled
- **THEN** the two reports differ by something other than the number of
  messages read

#### Scenario: A unidirectional transport is not a failure

- **WHEN** a transport provides no `receive` capability
- **THEN** it is skipped without being counted as a failure

### Requirement: An unrecognised inbound payload is reported, not discarded

The system SHALL report any inbound payload it cannot interpret, with enough
detail to diagnose the mismatch. An uninterpretable payload SHALL NOT be
silently discarded, and SHALL NOT be represented as an absence of messages.

Payloads the system recognises and deliberately ignores — delivery receipts,
typing indicators, read receipts, and transcripts of messages sent to a third
party — SHALL continue to be dropped without report, because they are expected
and constant.

The report SHALL describe the payload's structure — which members were present,
the sender, and the receipt time — and SHALL NOT include message body content,
which may carry an interview answer or alert detail that does not belong in a
log.

#### Scenario: A malformed transport result is surfaced

- **WHEN** a transport returns a result whose shape does not match the contract
- **THEN** the mismatch is reported with the structure received, rather than
  being treated as an empty queue

#### Scenario: An unrecognised envelope is surfaced

- **WHEN** an inbound envelope carries none of the known message members
- **THEN** it is reported with the member names it did carry

#### Scenario: Known non-replies stay quiet

- **WHEN** a delivery receipt, typing indicator, or third-party transcript arrives
- **THEN** it is dropped without a report

#### Scenario: Bodies are not logged

- **WHEN** an unrecognised payload is reported
- **THEN** the report contains structural detail but no message body content
