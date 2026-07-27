## ADDED Requirements

### Requirement: Per-operation authorization over SSH

The remote API SHALL identify the caller as a named principal (bound at enrollment by
sshd via a per-key forced command) and authorize the specific requested
`command:subcommand` against that principal's grants, deny-by-default. A shell login SHALL
NOT be required or granted; existing SSH login traffic on other accounts SHALL be
untouched, and no new inbound port SHALL be introduced.

#### Scenario: Granted command is dispatched

- **WHEN** an enrolled principal submits a `command` (structured `argv`) for a
  `command:subcommand` it has been granted
- **THEN** `api-serve` SHALL dispatch it into in-process `runCli(argv)`
- **AND** SHALL stream `progress`/`log` markers and a terminal `result` message back

#### Scenario: Ungranted command is denied

- **WHEN** a principal submits a command for a `command:subcommand` it has NOT been granted
- **THEN** `api-serve` SHALL deny the request without executing it (deny-by-default)

#### Scenario: No shell string is ever executed

- **WHEN** any command is submitted
- **THEN** it SHALL arrive as a structured `argv` array validated at the boundary (Zod),
  never a shell string handed to `exec`

### Requirement: Structured streaming protocol

The API SHALL use a versioned, transport-neutral message schema — a tagged union of
`command` | `progress` | `log` | `interview` | `answer` | `result` | `error` | `cancel` —
so clients render discrete typed events rather than screen-scraping ANSI stdout.

#### Scenario: Output streamed as discrete events

- **WHEN** a running command emits `ProgressDisplay` protocol markers
- **THEN** the server SHALL forward each as a discrete `progress`/`log` message
- **AND** the client SHALL render them through its **local** `ProgressDisplay`

### Requirement: Interview bridge including mid-run questions

For the duration of a run, the server SHALL register a remote responder on the event bus
and forward every `*.required.*` interview family (config/secret/ensure/aspect/generic) to
the client as an `interview` message, carrying the client's `answer` back via `bus.reply`.
Questions raised **mid-run** (discovered inside hook execution) SHALL be handled
identically to those asked up front, with no separate machinery. All `InterviewKind`s
(`text`/`confirm`/`select`/`multiselect`) SHALL be supported.

#### Scenario: Up-front interview answered remotely

- **WHEN** a command raises a `config.required.*` question before execution
- **THEN** the server SHALL forward it as an `interview` message
- **AND** the client's answer SHALL be delivered to a responder that calls `bus.reply`

#### Scenario: Mid-run ensure interview

- **WHEN** a deploy raises a mid-run ensure question (e.g. `dns_registrar` unmanaged-domain)
  inside hook execution
- **THEN** the server SHALL forward it as an `interview` message just like an up-front one
- **AND** the run SHALL continue after the client answers

### Requirement: Secret values never land in the events DB

A secret interview SHALL carry only `{acknowledged}` over the wire, and a remote
`secret set` SHALL upload an envelope-encrypted blob written straight to the encrypted
store. No secret value SHALL be written to the events database.

#### Scenario: Remote secret set

- **WHEN** a client performs a remote `secret set`
- **THEN** the value SHALL travel as an envelope-encrypted blob
- **AND** SHALL be written directly to the encrypted store, never to the events DB
