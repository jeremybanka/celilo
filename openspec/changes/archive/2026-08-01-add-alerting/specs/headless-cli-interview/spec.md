## MODIFIED Requirements

### Requirement: Responders render or supply answers

celilo SHALL support at least three responders for interview questions: a
terminal-responder started only when stdin is a TTY (renders by question `type`
and replies with the operator's answer), a programmatic responder
(`celilo events respond --values <file>`) answering by `scope.key` for unattended
runs, and a one-shot responder (`celilo events reply <id> <value>`) answering a
single pending question. All three SHALL handle the generic `interview.*` family.

A **notification-transport responder** MAY additionally be registered by a module
providing the `notification` capability with a bidirectional transport. It
delivers a question to a route and publishes the operator's inbound reply as the
answer. It SHALL be additive, never exclusive: when stdin is a TTY the
terminal-responder answers, and the notification responder SHALL NOT pre-empt it.
Otherwise a command run from a terminal would appear to hang while silently
waiting for a reply on someone's phone.

#### Scenario: TTY vs non-TTY

- **WHEN** a command runs interactively
- **THEN** a terminal-responder SHALL render the bus question with clack and reply
  with the operator's answer
- **AND** **WHEN** the same command runs without a TTY
- **THEN** no terminal-responder is started and the question is answered by a
  programmatic or one-shot responder instead

#### Scenario: A notification transport is configured and a TTY is attached

- **WHEN** a command runs interactively while a bidirectional notification
  transport is configured
- **THEN** the question SHALL be presented at the terminal
- **AND** the operator SHALL NOT be required to answer from the transport

#### Scenario: A notification transport is configured and no TTY is attached

- **WHEN** a command runs without a TTY while a bidirectional notification
  transport is configured
- **THEN** the question SHALL be delivered to a route on that transport
- **AND** an inbound reply carrying the matching token SHALL be published as the
  answer

## ADDED Requirements

### Requirement: Messaging transports decline the secret family

A responder whose transport carries the question text to a human-readable
message store (a chat or SMS transport) SHALL decline interview questions raised
with `secret: true`, and SHALL direct the operator to answer at a terminal
instead.

This follows from *"Secrets never travel in a reply payload"* rather than
qualifying it. That requirement is satisfied by writing the plaintext
out-of-band to the encrypted store and replying only `{ acknowledged: true }` —
but the out-of-band write is meaningless when the inbound channel is itself the
exposure: the operator would have to type the secret into a chat, placing it in
the transport's message store, the device's history, and any other route on the
policy before the responder ever receives it.

#### Scenario: A secret question is raised while a messaging transport is configured

- **WHEN** an interview question with `secret: true` is raised
- **THEN** the messaging-transport responder SHALL NOT deliver it to any route
- **AND** the operator SHALL be directed to answer it at a terminal

#### Scenario: A non-secret question is raised

- **WHEN** an interview question without `secret: true` is raised
- **THEN** the messaging-transport responder MAY deliver it normally
