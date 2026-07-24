# Complex Variable Types

## Purpose

Module configuration must express structured data — arrays of objects such as DNS
zone records, firewall rules, or user lists — not just primitives. Celilo's
variable system supports arrays and nested objects in module config in addition
to strings, numbers, and booleans, storing them distinctly from primitives,
validating them against a module's JSON Schema at configuration time, and passing
them through losslessly to Ansible host_vars. Backwards compatibility with
primitive-only modules is preserved.

## Requirements

### Requirement: Support arrays and objects in module config

Module configuration SHALL support arrays (including arrays of objects) and
nested objects as values, in addition to primitive strings, numbers, and
booleans. Structure SHALL be preserved end to end from configuration through to
the generated inventory.

#### Scenario: An array of objects is stored and retrieved intact

- **WHEN** a module config value is set to an array of objects (e.g. zone records)
- **THEN** retrieving that value SHALL return the same array of objects, with
  nested structure and types preserved

### Requirement: Distinct storage for complex values

Celilo SHALL store complex values (arrays and objects) as JSON in a dedicated
`value_json` column of `module_configs`, and primitive values in the `value`
column. For a complex value, `value` SHALL be empty and `value_json` SHALL hold
the JSON; for a primitive, `value_json` SHALL be null.

#### Scenario: Storage column selected by value type

- **WHEN** a complex value is set
- **THEN** it SHALL be written to `value_json` as JSON with `value` left empty
- **AND WHEN** a primitive value is set, it SHALL be written to `value` with
  `value_json` null

### Requirement: CLI configuration via file reference or inline JSON

The `module config set` command SHALL accept complex values either as an `@file`
reference (read JSON from the named file) or as an inline JSON string. Celilo
SHALL auto-detect the form: a value beginning with `@` is read from the file;
otherwise it is parsed as JSON, falling back to a plain string.

#### Scenario: Complex value set from a file

- **WHEN** a user runs `module config set <id> <key> @records.json`
- **THEN** celilo SHALL read `records.json`, parse it as JSON, and store the
  resulting complex value

#### Scenario: Complex value set inline

- **WHEN** a user runs `module config set <id> <key> '[{"name":"www"}]'`
- **THEN** celilo SHALL parse the inline JSON and store the resulting array

### Requirement: Schema validation of complex values

When a module provides a `schema/user_config.json` JSON Schema entry for the key
being set, celilo SHALL validate the complex value against that schema at
configuration time and reject a value that violates it with a clear error naming
the offending path and constraint. Keys absent from the schema (or modules with
no schema) SHALL be accepted without complex-type validation.

#### Scenario: An invalid value is rejected at set time

- **WHEN** a user sets a value whose structure violates the module's JSON Schema
  (e.g. a DNS record `type` outside the allowed enum)
- **THEN** celilo SHALL reject the set with an error identifying the invalid
  field, before storing anything

### Requirement: Human-readable display of complex values

`module config get` SHALL display complex values in human-readable form
(pretty-printed JSON), while primitives are shown as plain key-value pairs.

#### Scenario: A complex value is pretty-printed

- **WHEN** a user gets a config key whose value is an array or object
- **THEN** celilo SHALL print it as indented, pretty-printed JSON

### Requirement: Complex values flow to Ansible host_vars unchanged

A complex config value SHALL be emitted into the generated
`host_vars/<hostname>.yml` as a type-preserving YAML structure that Ansible can
iterate and index directly, with no transformation required by celilo.

#### Scenario: Zone records reach host_vars as a YAML list

- **WHEN** a module with configured array-of-objects data is generated
- **THEN** that data SHALL appear in `host_vars/<hostname>.yml` as a YAML list of
  mappings usable by Ansible's `{% for %}` and `{{ item.field }}`

### Requirement: Backwards compatibility with primitive config

Existing primitive-only modules and their stored configurations SHALL continue
to work without migration. A row with `value_json` null SHALL be interpreted
exactly as before, and a module without a JSON Schema SHALL still accept
primitive configuration.

#### Scenario: A legacy primitive config is unaffected

- **WHEN** a primitive value stored with `value_json` null is read
- **THEN** it SHALL be parsed as its primitive type exactly as before complex
  support existed

### Requirement: Input safety for complex config

Celilo SHALL guard complex-config input at the trust boundary: it SHALL reject
malformed JSON with a clear error, reject an `@file` whose path is missing or
escapes the working directory, and enforce a maximum config file size to prevent
resource exhaustion.

#### Scenario: A path-traversal file reference is rejected

- **WHEN** a user references `@` with a path resolving outside the current working
  directory
- **THEN** celilo SHALL reject the set rather than read the file

#### Scenario: Malformed JSON is rejected

- **WHEN** an inline value or `@file` content is not valid JSON but is intended as
  a complex value
- **THEN** celilo SHALL reject it with an error indicating the JSON is invalid
