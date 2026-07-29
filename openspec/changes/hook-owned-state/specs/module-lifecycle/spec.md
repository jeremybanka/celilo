## ADDED Requirements

### Requirement: Hook-discovered state is a declared category

State that a hook learns at runtime and that nothing can recompute — a firewall's
external IP, a minted service token, a credential that has been consumed — SHALL
be declared in the module's manifest before it can be persisted.

Sensitivity SHALL determine only WHERE it is stored, not whether it may exist:
sensitive values are declared in `secrets.declares` and stored encrypted;
non-sensitive values are declared as a `variables.owns` entry with
`source: hook` and stored as ordinary module config. A value SHALL NOT be
encrypted merely because no other write path exists.

A `source: hook` variable SHALL NOT be prompted for by the configuration
interview and SHALL be rejected by `celilo module config set`, because it is
neither operator input nor operator-settable — the owning module's hooks are its
only writer.

#### Scenario: A non-sensitive discovered value is stored as config

- **WHEN** a hook persists a value declared as `source: hook`
- **THEN** it is stored as module configuration in plaintext, not as an encrypted
  secret

#### Scenario: The interview never asks for hook-owned state

- **WHEN** a module declaring a `source: hook` variable is configured
- **THEN** the interview does not prompt for it, and its absence does not block
  deployment

#### Scenario: An operator cannot hand-set hook-owned state

- **WHEN** an operator runs `celilo module config set` against a `source: hook`
  variable
- **THEN** the command fails, explaining that the value is written by the
  module's hooks

### Requirement: Hooks persist state explicitly, never by returning it

A lifecycle hook SHALL persist and clear its own module's declared state through
explicit, typed accessors on the hook context (`context.secrets` for declared
secrets, `context.config` for `source: hook` variables), and the framework SHALL
NOT persist any part of a hook's return value.

Each accessor SHALL support reading, setting, and deleting. A `set` or `delete`
naming something the module has not declared — in the store that accessor owns —
SHALL fail loudly, naming the module and its declared names. An undeclared name
is an error, not a warning, so that everything a module persists is legible from
its manifest.

The behavior SHALL be identical on every deploy path. Because the write is
performed inside the hook invocation rather than by post-processing the hook's
result, no deploy path can omit it.

#### Scenario: A hook sets a declared value

- **WHEN** a hook calls `set(name, value)` on the accessor whose store declares
  that name
- **THEN** the value is persisted and is visible to subsequent hooks and
  capability functions of that module

#### Scenario: An undeclared name is refused

- **WHEN** a hook calls `set` with a name its manifest does not declare
- **THEN** the call throws, naming the module and its declared names, and nothing
  is written

#### Scenario: The stores do not overlap

- **WHEN** a hook attempts to write a `source: hook` config name through the
  secrets accessor, or a declared secret through the config accessor
- **THEN** the call throws — the manifest, not the call site, decides where a
  value lives

#### Scenario: A returned record is not persisted

- **WHEN** a hook returns a record containing string values
- **THEN** the framework persists none of them

#### Scenario: A systemless module's write persists

- **WHEN** a module with no infrastructure requirement persists state from its
  `on_install` hook
- **THEN** it is stored, exactly as it would be for a module that provisions
  infrastructure

#### Scenario: A hook clears state it no longer needs

- **WHEN** a hook calls `delete(name)` for a declared name
- **THEN** the stored value is removed

### Requirement: State writes are incremental by default and atomic on request

A `set` SHALL take effect when called, so a hook performing several independent
setup steps retains the progress of the steps that succeeded.

A hook requiring all-or-nothing semantics SHALL be able to request them
explicitly by performing its writes inside `transaction(fn)`, which SHALL commit
every buffered write only if `fn` completes successfully and SHALL discard them
all if it throws.

#### Scenario: Partial progress is retained after a later failure

- **WHEN** a hook sets value A, then throws before setting value B
- **THEN** A remains persisted

#### Scenario: A transactional block discards on failure

- **WHEN** a hook sets A and B inside `transaction` and the block throws
- **THEN** neither A nor B is persisted

### Requirement: Cross-module writes are framework-mediated

A hook SHALL only persist its own module's state. Where the framework itself must
record a value onto a DIFFERENT module — a provider learning something during a
consumer's deploy, as `container_created` does — it SHALL do so through a single
named framework operation, not by a hook reaching across module boundaries and
not by sweeping a hook's return value.

#### Scenario: A hook cannot write another module's state

- **WHEN** a hook attempts to persist a value belonging to a module other than
  its own
- **THEN** there is no API by which it can do so

#### Scenario: The framework records a provider value during a consumer deploy

- **WHEN** the framework must persist a value onto the provider module during a
  capability handshake
- **THEN** it uses the dedicated provider-write operation, whose target module is
  explicit at the call site
