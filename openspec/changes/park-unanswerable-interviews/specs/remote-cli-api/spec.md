## ADDED Requirements

### Requirement: An unanswerable interview parks rather than resolving

A question that no responder can decide SHALL remain unanswered and the asking command
SHALL remain blocked. No component SHALL resolve a question to its `defaultValue`, and no
component SHALL emit a correlated reply merely to unblock the asker.

#### Scenario: The client cannot reach a decider

- **WHEN** a remote client receives an `interview` message and has no TTY and no
  pre-staged answer for its `<scope>.<key>`
- **THEN** it SHALL NOT render a prompt against its own stdin
- **AND** it SHALL NOT cause a correlated reply to be emitted for that query
- **AND** the query SHALL remain unanswered on the bus, identifiable by event id

#### Scenario: A parked command resumes when answered later

- **WHEN** a command is parked on an unanswered query
- **AND** any responder subsequently emits a correlated reply for that query's event id
- **THEN** the command SHALL resume and use the supplied value
- **AND** a reply of `false` to a confirm SHALL be reported as a decline, distinct from
  the question having gone unanswered

#### Scenario: A default is never a decision

- **WHEN** a question carries a `defaultValue` and no decider answers it
- **THEN** the command SHALL NOT proceed as though the default had been chosen

### Requirement: A parked command survives its caller

A command parked on an unanswered question SHALL outlive the client session that started
it, so the answer can arrive from a different responder at a later time.

#### Scenario: The caller leaves while a command is parked

- **WHEN** a client disconnects while its command is parked on a query
- **THEN** the server SHALL keep the command alive, registered under a session id
- **AND** SHALL NOT terminate the command as a consequence of the transport closing

#### Scenario: A caller re-attaches to a parked session

- **WHEN** a client sends `attach` for a known session id
- **THEN** the server SHALL resume streaming that session's `progress`/`log` output
- **AND** SHALL deliver the terminal `result` to the attached client

#### Scenario: Only the owning principal may attach

- **WHEN** a principal sends `attach` for a session started by a different principal
- **THEN** the server SHALL deny it, consistent with deny-by-default authorization

### Requirement: A caller is told it is blocked rather than hanging

A caller whose command parks SHALL receive a terminal-for-now `blocked` message naming
what is being asked and how to answer it, rather than an indefinite silent wait.

#### Scenario: An MCP-driven command parks

- **WHEN** a command driven over the MCP parks on a query with no pre-staged answer
- **THEN** the tool call SHALL return `{blocked, sessionId, eventId, question}`
- **AND** SHALL NOT hang, and SHALL NOT report the command as failed or declined

#### Scenario: The driver answers and collects the outcome

- **WHEN** the driver answers the named event id via `events reply`
- **AND** attaches to the named session id
- **THEN** it SHALL receive that command's remaining output and terminal result

#### Scenario: A pre-staged answer still short-circuits

- **WHEN** the caller supplied an answer for the question's `<scope>.<key>`
- **THEN** the command SHALL be answered inline and SHALL NOT park

### Requirement: Unanswered questions are visible to an operator

An unanswered interview query SHALL be listable by a first-class command. Listing pending
subscriber *deliveries* SHALL NOT be presented as, or relied upon as, a view of unanswered
questions.

#### Scenario: Listing what is waiting on a decision

- **WHEN** an operator lists unanswered interviews
- **THEN** each entry SHALL carry the query's event id, its `<scope>.<key>`, the question
  text, its age, and the blocked session id if any
- **AND** the listing SHALL be non-empty for as long as a command is parked on a question

#### Scenario: Answering from the listing

- **WHEN** an operator answers a listed entry by its event id
- **THEN** the parked command SHALL resume

### Requirement: A parked session is bounded and owned

A parked session SHALL NOT be able to hold resources indefinitely without an owner or a
deadline.

#### Scenario: A parked session expires

- **WHEN** a session remains parked beyond its TTL with no answer and no attached client
- **THEN** the server SHALL reap it and release what it holds
- **AND** SHALL answer the outstanding query as `abandoned`
- **AND** the command SHALL fail with a message naming the decision that was never made

#### Scenario: Abandoned is distinct from declined and from unanswered

- **WHEN** a command ends because its question was abandoned on expiry
- **THEN** its report SHALL NOT say the operator declined
- **AND** SHALL be distinguishable from a question that is still awaiting an answer

#### Scenario: Abandonment is retained as history

- **WHEN** a session is reaped
- **THEN** the record SHALL be retained rather than deleted, so a repeatedly-parking
  command is detectable
