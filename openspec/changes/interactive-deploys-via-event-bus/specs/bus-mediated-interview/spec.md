## ADDED Requirements

### Requirement: No --no-interactive flag

The system SHALL NOT expose a `--no-interactive` flag on `module deploy` or thread a
`noInteractive` option through the deploy pipeline. The fail-fast behavior it provided SHALL
be served by the responder-liveness probe: on a non-TTY deploy with no responder listening,
an interview site SHALL throw an actionable error naming the blocked prompt and remediations
rather than hanging.

#### Scenario: Non-TTY deploy with no responder fails loudly

- **WHEN** a deploy runs without a TTY and needs operator input, with no responder listening
- **THEN** the responder-liveness probe SHALL detect no responder
- **AND** the deploy SHALL fail with an actionable error naming the blocked prompt, not hang indefinitely

#### Scenario: No flag needed to drive a deploy programmatically

- **WHEN** a subscriber (Claude subagent, `events respond`, or a test `busResponder` fixture) is listening
- **THEN** the deploy SHALL proceed by receiving replies over the bus
- **AND** SHALL require no `--no-interactive` flag and no pre-staged `module config set` calls

### Requirement: Reply validation with bounded retry

When a winning reply fails the variable's declared `pattern`, the deploy SHALL re-emit the
query carrying `previousError` and an `attempt` counter, resuming the race. Retries SHALL be
bounded; after the bound the deploy SHALL fail with an actionable error identifying the
variable and the misbehaving responder.

#### Scenario: Invalid reply triggers a re-emit

- **WHEN** a responder replies with a value that fails the variable's `pattern`
- **THEN** the deploy SHALL re-emit the query with `previousError` set
- **AND** after the retry bound is exceeded SHALL fail naming the variable and that replies stayed invalid

### Requirement: A Claude config-responder subagent

The system SHALL ship a Claude subagent that subscribes to `config.required.*`,
`secret.required.*`, and `ensure.required.*` and answers from available context. For secret
requests it SHALL obtain explicit user confirmation before setting a value out-of-band.

#### Scenario: Subagent answers a config query

- **WHEN** a deploy emits `config.required.<module>.<key>` and the subagent has enough context to answer
- **THEN** the subagent SHALL reply with the value over the bus

#### Scenario: Subagent confirms before setting a secret

- **WHEN** a deploy emits `secret.required.<module>.<key>`
- **THEN** the subagent SHALL confirm with the user before invoking `module secret set` and replying acknowledged
