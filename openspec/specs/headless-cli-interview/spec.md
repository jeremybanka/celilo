# Headless CLI Interview

## Purpose

Every operator command MUST be drivable to completion without a TTY. celilo
routes all interactive decisions (confirmations, choices, missing required
values) through the event-bus interview mechanism, so the same decision can be
answered by an interactive operator at a terminal, by an automated policy, or by
a Claude session over non-TTY SSH — identically in each case. An interactive
prompt is only a convenience rendering of a bus question, never the sole input
path.
## Requirements
### Requirement: Canonical input mechanism is the event-bus interview

Every operator interactive decision SHALL be raised as an event-bus interview
question and blocked until a correlated reply is received. No command SHALL use
direct stdin / clack prompts as its only input path. The bus question is the
universal fallback; interactive rendering is one consumer of it, not an
independent input path.

#### Scenario: A command needs a missing value on a non-TTY session

- **WHEN** an operator command runs without a TTY and needs a value it was not
  given
- **THEN** celilo SHALL emit a `*.required.*` interview event and block until a
  responder emits a correlated reply
- **AND** the command SHALL complete with zero keyboard interaction if a
  responder answers

### Requirement: Generic interview primitive

celilo SHALL provide a generic interview family `interview.required.<scope>.<key>`
and a single helper `askInterview({ scope, key, type, message, options?, secret?,
validateHint? })` that wraps the bus interview. The legacy clack prompt helpers
(`promptText`, `promptPassword`, `promptConfirm`) SHALL be reimplemented on top of
this primitive so existing callers become bus-backed automatically.

#### Scenario: A non-module command asks a question

- **WHEN** a command that is not a module deploy (e.g. `service add`, `system
  init`) needs an answer that is not a module-config key
- **THEN** it SHALL raise an `interview.required.<scope>.<key>` question via
  `askInterview` rather than calling a clack helper directly

### Requirement: Every question carries a stable identity

Each interview question SHALL carry a stable `scope.key` identity (e.g.
`service:proxmox-home-lab.default_target_node`) so a headless responder can answer
it by key without a human reading the message text.

#### Scenario: Programmatic responder answers by key

- **WHEN** a `--values` JSON map supplies a value for a question's `scope.key`
- **THEN** the programmatic responder SHALL answer that question from the map
  without prompting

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

### Requirement: Secrets never travel in a reply payload

Interview secrets (raised with `secret: true`) SHALL NOT transit the bus in
cleartext. For module secrets that have an existing encrypted store, the responder
SHALL write the plaintext out-of-band to that store and emit only
`{ acknowledged: true }`. No secret SHALL land in the events database in
cleartext.

#### Scenario: A module secret is requested

- **WHEN** a command raises a `secret: true` interview for a module secret
- **THEN** the responder SHALL write the value directly to the encrypted module
  secret store keyed by `module.key`
- **AND** the bus reply SHALL contain only `{ acknowledged: true }`

### Requirement: Service credentials resolve via flag or environment

Because a service does not yet exist at `service add` time, there is no encrypted
store to write a service credential to; therefore service-credential secrets
(provider tokens, SSH passwords) SHALL resolve via CLI flag or environment
variable, never over the bus. The interactive fallback MAY be a local clack
`password` prompt because it is a local secret read, not a bus-routed input.
Non-secret answers in the same command still route through the bus interview.

#### Scenario: Headless service add

- **WHEN** `service add proxmox` runs without a TTY
- **THEN** the provider token SHALL be supplied via flag (e.g.
  `--api-token-secret`) or environment variable (e.g. `PROXMOX_API_TOKEN_SECRET`)
- **AND** the non-secret answers (name, zones, target node, storage, template
  choices) SHALL be answered through the bus interview

### Requirement: Flags remain a first-class non-interactive path

Where a CLI flag exists for a value, the flag SHALL pre-fill the answer and the
bus question SHALL be raised only for what is still missing, mirroring the deploy
path. A supplied flag always wins over the interview.

#### Scenario: Flag pre-fills the answer

- **WHEN** a command is given a flag whose value satisfies an interview question
- **THEN** that question SHALL NOT be raised and the flag value SHALL be used

### Requirement: Recurrence gate prevents new interactive-only commands

A test SHALL walk `src/cli/commands/*.ts` and fail any command file that imports
`@clack/prompts` or a `prompts.ts` interactive input helper, unless the file is the
terminal-responder or on an explicit allow-list. A local clack `password` prompt
SHALL be allow-listed only when the command also exposes a flag/env path for that
secret.

#### Scenario: A new command reintroduces a raw prompt

- **WHEN** a new `commands/*.ts` file imports clack for input and is not on the
  allow-list
- **THEN** the recurrence-gate test SHALL fail, blocking the change in CI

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

