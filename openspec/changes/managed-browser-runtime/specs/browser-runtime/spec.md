## ADDED Requirements

### Requirement: celilo provisions the browser on the management host

celilo SHALL install a browser on the management host as part of the management
system, in the same way it installs ansible and terraform. A module SHALL NOT be
required to install a browser, and SHALL NOT be expected to find one that
something else installed.

The browser SHALL be installed into a shared, root-owned location readable by the
service user that runs hooks — never into an individual operator's home
directory, where its presence depends on who last ran what.

The version SHALL be declared in exactly one place, as management-module
configuration, and that declaration SHALL be what the installation follows.

#### Scenario: A management host is built from scratch

- **WHEN** a management host is deployed from the management module
- **THEN** the pinned browser SHALL be present and launchable
- **AND** no manual step SHALL be required to make a browser-driven check work

#### Scenario: The browser is already at the pinned version

- **WHEN** the management deployment runs again
- **THEN** the installation SHALL be skipped rather than repeated

#### Scenario: Text must be measurable

- **WHEN** the browser is provisioned
- **THEN** a font package SHALL be installed alongside it
- **AND** a rendered text node SHALL have a non-zero layout box, so a consumer
  may assert on visibility rather than only on DOM presence

### Requirement: The browser is named by a stable path, not by a version

celilo SHALL expose the provisioned browser at a stable filesystem path that does
not change when the browser version changes. Changing the pinned version SHALL
NOT require any consumer to be republished.

Consumers SHALL obtain that path from a resolver function exported by
`@celilo/capabilities`, and SHALL pass it to the browser launcher as an explicit
executable path.

An explicit executable path is required rather than optional: a Playwright client
otherwise resolves its browser through a cache directory keyed by a revision that
is a property of the CLIENT version, so bumping a consumer's client silently
changes which directory it looks in. Passing the path bypasses that resolution
and is the only arrangement under which a client bump cannot move the browser out
from under a consumer.

#### Scenario: A consumer launches a browser

- **WHEN** a module's hook or event-bus subscriber launches a browser
- **THEN** it SHALL resolve the executable path from `@celilo/capabilities`
- **AND** SHALL pass that path to the launcher

#### Scenario: A consumer bumps its browser client version

- **WHEN** a consumer's bundled browser-client dependency is upgraded
- **THEN** the browser it launches SHALL be unchanged
- **AND** no reinstallation on the management host SHALL be required

#### Scenario: The pinned version is bumped

- **WHEN** the management module's pinned browser version changes and the
  management system is redeployed
- **THEN** the stable path SHALL point at the new build
- **AND** consumers SHALL pick it up without being republished

### Requirement: The resolver is reachable from every execution context that launches a browser

The resolver SHALL be a function importable from `@celilo/capabilities`, not a
field on the hook context.

Not every browser launch happens inside a hook. An event-bus subscriber runs as a
separate subprocess and receives no hook context, no injected configuration and no
injected secrets; a contract carried only on the hook context would serve one of
the two launch sites in the module that has two.

#### Scenario: A bus subscriber launches a browser

- **WHEN** an event-bus subscriber needs the provisioned browser
- **THEN** it SHALL obtain the path by the same means a hook does
- **AND** SHALL NOT require the dispatcher to inject anything

### Requirement: An unusable browser is a named failing check, not an escaped exception

When the provisioned browser is absent, its target is missing, or it is not
executable, the resolver SHALL throw a typed error whose message names the
remedy.

A consumer whose check drives a browser SHALL perform the launch inside the same
guard as its assertions, and SHALL report a named failing check item rather than
allowing the error to escape the hook.

This is a requirement rather than a suggestion because of how the framework
already behaves: a hook that fails to execute deliberately reports nothing about
its individual checks, which is correct for an unreachable system and wrong for a
missing browser. An escaped launch error therefore produces an unattributable
module-level alert carrying a raw launcher message, suppresses every other check
in the same hook, and — where the same hook backs both a monitor and deploy
verification — takes out both.

#### Scenario: The browser is missing when a check runs

- **WHEN** a browser-driven check runs on a host where the provisioned browser is
  absent
- **THEN** the check SHALL record a failing item naming the browser as the cause
- **AND** the other checks in the same hook SHALL still run

#### Scenario: The error is distinguishable from an application failure

- **WHEN** a consumer catches a resolver error
- **THEN** it SHALL be able to distinguish "no browser on this host" from "the
  page did not render" without matching on message text

### Requirement: `system doctor` reports the browser

`celilo system doctor` SHALL report whether the provisioned browser is present
and executable, alongside the other management-host prerequisites it already
reports.

An operator SHALL be able to answer "will the next browser-driven check be able
to start?" by asking, rather than by observing a failure.

#### Scenario: The browser is missing

- **WHEN** `celilo system doctor` runs on a management host with no provisioned
  browser
- **THEN** it SHALL report the browser as missing
- **AND** SHALL name the remedy

#### Scenario: The browser is present

- **WHEN** the provisioned browser is present and executable
- **THEN** `celilo system doctor` SHALL report it, with its version
