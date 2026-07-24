# hook-authoring-api Specification

## Purpose
TBD - created by archiving change hook-api-v2. Update Purpose after archive.
## Requirements
### Requirement: Typed hook definition via defineHook

`@celilo/capabilities` SHALL export a `defineHook` helper and composed capability
interface types so that a hook declaring its required capabilities as a `const`
list receives a context where those capabilities and its config are strongly
typed, without redeclaring interfaces or casting.

#### Scenario: Required capabilities are typed and non-null

- **WHEN** a hook is defined with `defineHook({ requires: ['public_web', 'idp'] as const, handler })`
- **THEN** inside the handler `capabilities.public_web` and `capabilities.idp` SHALL be typed to their interfaces and non-null (no null-check or cast required)

#### Scenario: Optional capabilities are partial

- **WHEN** a hook declares a capability under `optional`
- **THEN** that capability SHALL be typed as possibly-undefined and require a null-check before use

### Requirement: Required capability presence is enforced at invocation

Before running a hook handler, the executor SHALL verify that every capability in
the module's `requires.capabilities` has an installed provider, and SHALL fail
fast with a message naming the missing capability and how to satisfy it when one
is absent.

#### Scenario: Missing required provider

- **WHEN** a hook requires `idp` but no module providing `idp` is installed
- **THEN** the executor SHALL refuse to run the handler and SHALL report which capability is missing and that a provider must be installed first

### Requirement: Config type generated from variables.owns

Celilo SHALL generate a per-module `celilo/types.d.ts` `Config` interface from the
manifest's `variables.owns`, committed alongside the manifest, so hook `config` is
typed. Required variables (or those with a default) SHALL be non-optional fields;
optional variables without a default SHALL be optional. The executor SHALL assert
every required variable is present before running the hook.

#### Scenario: Generate and drift-check types

- **WHEN** `celilo module types generate <path>` runs against a manifest
- **THEN** it SHALL write a `Config` interface reflecting each `variables.owns` entry's type and optionality
- **AND** `celilo module types check <path>` SHALL fail if the committed file diverges from the manifest

#### Scenario: Required variable missing at runtime

- **WHEN** a hook is invoked and a `required: true` variable is absent after defaults and derivation
- **THEN** the executor SHALL fail fast with a message telling the operator to set the variable

### Requirement: Higher-level capability operations

Capabilities SHALL expose composed higher-level operations alongside their
primitives, so common patterns need one call rather than several. `public_web`
SHALL provide `publishStaticSite` and `registerReverseProxy`; the underlying
`register_route` / `upload_static_assets` primitives SHALL remain available.

#### Scenario: Publish a static site in one call

- **WHEN** a hook calls `publishStaticSite({ path, sourceDir, clientConfig })`
- **THEN** the framework SHALL write the client config as `window.__MODULE_CONFIG__`, upload the assets, and register the route in a single operation

### Requirement: Framework auto-logging of capability calls

The framework SHALL log each capability method call at the framework layer — a
start marker, a success marker, and an error marker on throw — using method names
only and never request parameters or result summaries, so authors do not write
per-call progress logs and secrets are never logged.

#### Scenario: A capability call is logged without payload

- **WHEN** a hook invokes a capability method that succeeds
- **THEN** the framework SHALL emit a `→ <capability>.<method>` and `✓ <capability>.<method>` log with no request or result data

#### Scenario: A capability call throws

- **WHEN** a capability method throws
- **THEN** the framework SHALL log `✗ <capability>.<method>: <message>` at error level and re-throw

### Requirement: Public capability API omits framework-internal identifiers

The public capability request API SHALL NOT require `moduleId` or `slug`; the
framework SHALL inject the module identity when constructing each capability
factory. Per-module route cleanup semantics SHALL be preserved internally.

#### Scenario: Register a route without moduleId

- **WHEN** a hook registers a route
- **THEN** the call SHALL NOT require a `moduleId` or `slug` argument
- **AND** the route SHALL still be stored keyed to the calling module so uninstall cleans up only that module's routes

### Requirement: Capability providers defined via defineCapabilityFunction

Capability providers SHALL declare their factory via `defineCapabilityFunction`,
which infers the required return shape from the capability's registry interface
(so a missing or mis-typed method is a compile-time error), injects a logger, and
applies the auto-logging decorator.

#### Scenario: Provider return shape is enforced

- **WHEN** a provider declares `defineCapabilityFunction({ capability: 'idp', handler })` but the returned object omits or mis-types a method of `IdpCapability`
- **THEN** the code SHALL fail to type-check

