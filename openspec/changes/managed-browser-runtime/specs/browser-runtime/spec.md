## ADDED Requirements

### Requirement: celilo provisions the browser on the management host

celilo SHALL be able to install a browser on the management host as part of the
management system, in the same way it installs Docker and Terraform: on request,
through management-module configuration. A module SHALL NOT be required to install
a browser, and SHALL NOT be expected to find one that something else installed.

The browser SHALL be DECLARED as a management-host prerequisite unconditionally,
whether or not it is installed, so that its absence is reportable on a host that
needs one.

The browser SHALL be installed into a shared, root-owned location readable by the
service user that runs hooks — never into an individual operator's home
directory, where its presence depends on who last ran what.

The version SHALL be declared in exactly one place, as management-module
configuration, and that declaration SHALL be what the installation follows.

#### Scenario: A management host is built from scratch with the browser enabled

- **WHEN** a management host is deployed from the management module with browser
  installation enabled
- **THEN** the pinned browser SHALL be present and launchable
- **AND** no further manual step SHALL be required to make a browser-driven check
  work

#### Scenario: A management host that needs no browser

- **WHEN** a management host is deployed with browser installation not enabled
- **THEN** no browser SHALL be downloaded or installed
- **AND** the deployment SHALL NOT require reaching an external download host

#### Scenario: The browser is already at the pinned version

- **WHEN** the management deployment runs again
- **THEN** the installation SHALL be skipped rather than repeated

#### Scenario: The installed browser is described

- **WHEN** the browser is provisioned
- **THEN** the installation SHALL record what it installed — the browser name,
  which FLAVOUR of it (a full browser or a headless-only build), its version, the
  client version it was pinned to, the build revision, and a schema version
  identifying the record's own shape
- **AND** that record SHALL be the single source consulted by the resolver, by
  the operator-facing report, and by any drift check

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

The resolver SHALL additionally report the installed browser and client versions,
and which flavour of the browser is installed, so that a consumer depending on a
particular version or capability can assert on it and fail with an actionable
message rather than failing later inside the browser client.

Flavour is required, not decorative: a headless-only build cannot run headed. A
consumer that needs a capability the installed flavour lacks would otherwise
discover it as a launch failure and report it as a broken browser, which is a
FAILING check on a correctly provisioned host.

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

#### Scenario: A consumer requires a particular browser version

- **WHEN** a consumer needs a browser version or feature it cannot assume
- **THEN** it SHALL be able to read the installed versions from the resolver
- **AND** SHALL be able to report an unmet requirement as its own named failure

#### Scenario: A consumer needs a capability the installed flavour lacks

- **WHEN** a consumer requires a browser capability that the provisioned flavour
  does not provide
- **THEN** it SHALL be able to determine that from the resolver before launching
- **AND** SHALL report it as an unmet requirement rather than as a broken browser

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

### Requirement: An unusable browser is reported attributably, at the right severity

When the provisioned browser is absent, its target is missing, or it is not
executable, the resolver SHALL throw a typed error whose message names the
remedy.

The error SHALL distinguish **not provisioned** (no browser was ever installed on
this host) from **unusable** (one was installed and no longer works). These are
not shades of the same fault: the first is the expected state of a host that was
never meant to run browser checks, and the second is a regression of something
that worked.

A consumer SHALL NOT report *not provisioned* as a failing check. Reporting it as
a failure would take every module using a browser from verified to unverified on
any host that had not opted in — the module states a failing check `unhealthy`,
which withholds verification — so a single severity turns an opt-in tool into a
fleet-wide outage. A non-fatal report preserves the behaviour that exists today.

A consumer SHALL report *unusable* as a failing check. A launch that fails AFTER
the resolver succeeded SHALL also be treated as *unusable*, whatever error type
the browser client raises: a browser that resolved and then will not start has
stopped working, and SHALL NOT be reclassified.

Neither outcome SHALL abort the rest of the run: checks in the same run that do
not need a browser SHALL still execute. This is a requirement on the OUTCOME, not
on the use of any particular control-flow statement — whether an early return
skips them depends on whether the browser work is inline or in its own function,
and a blanket prohibition would require restructuring code that is already
correct.

A consumer whose only output is a job status SHALL still fail that job. Logging
the failure and then completing normally would report success for a run whose
browser check did not pass.

A consumer whose check drives a browser SHALL perform BOTH the loading of the
browser client AND the launch inside the same guard as its assertions, and SHALL
report the failure attributably rather than allowing it to escape.

Where the consumer produces named check items, it SHALL record a named failing
item. Where the consumer has no check list — an event-bus subscriber, whose only
output is a job status — it SHALL log the failure with the same detail. In BOTH
cases, checks in the same run that do not need a browser SHALL still run.

This is a requirement rather than a suggestion because of how the framework
already behaves: a hook that fails to execute deliberately reports nothing about
its individual checks, which is correct for an unreachable system and wrong for a
missing browser. An escaped launch error therefore produces an unattributable
module-level alert carrying a raw launcher message, suppresses every other check
in the same hook, and — where the same hook backs both a monitor and deploy
verification — takes out both.

#### Scenario: A check runs on a host with no browser provisioned

- **WHEN** a browser-driven check runs on a host where no browser has been
  installed
- **THEN** the check SHALL report non-fatally, naming how to provision one
- **AND** the module SHALL NOT be prevented from verifying on that account
- **AND** the other checks in the same hook SHALL still run

#### Scenario: The provisioned browser has stopped working

- **WHEN** a browser was provisioned but its executable is missing, not executable,
  or fails to launch
- **THEN** the check SHALL record a failing item naming the browser as the cause
- **AND** the other checks in the same hook SHALL still run

#### Scenario: A revision is installed but its binary is not

- **WHEN** a browser directory is present for the pinned build but contains no
  usable executable
- **THEN** the resolver SHALL classify it as provisioned-but-unusable, NOT as
  never-provisioned
- **AND** SHALL NOT decide provisioning status from the presence of a directory

#### Scenario: Non-browser checks survive a browser failure

- **WHEN** a browser-driven check fails for any browser-related reason
- **THEN** every other check in the same run SHALL still execute and report

#### Scenario: A browser-driven subscriber cannot launch

- **WHEN** a browser launch fails in an execution context that produces no named
  check items
- **THEN** the failure SHALL be logged with the same detail a named item would
  carry
- **AND** the non-browser checks in the same run SHALL still run and report

#### Scenario: The error is distinguishable from an application failure

- **WHEN** a consumer catches a resolver error
- **THEN** it SHALL be able to distinguish "no browser on this host" from "the
  page did not render", and within the first, "never provisioned" from
  "provisioned and broken", without matching on message text

### Requirement: A module's artifact directory is resolvable outside a hook

The per-module directory a module writes diagnostic artifacts to SHALL be
resolvable from `@celilo/capabilities`, not only from the hook context.

The hook context is not available in every execution context a module runs code
in; a contract carried only there cannot be honoured by an event-bus subscriber.
The framework SHALL use the same resolution when it creates and collects that
directory, so the module store's layout has one definition.

The resolved directory SHALL be distinct per run. A consumer writing fixed
filenames SHALL NOT thereby overwrite a previous run's artifacts; namespacing runs
is the framework's responsibility, not the consumer's, so that retention has
something to retain.

#### Scenario: A subscriber writes a failure artifact

- **WHEN** an event-bus subscriber needs to write a diagnostic artifact
- **THEN** it SHALL resolve the same per-module directory a hook would write to
- **AND** SHALL NOT write to a temporary location that does not survive a reboot

#### Scenario: Two runs write the same filename

- **WHEN** two runs of the same check each write an artifact under the same
  filename
- **THEN** both SHALL be retained
- **AND** neither run SHALL have to vary its filenames to achieve that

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
- **AND** SHALL name the remedy, including how to enable its installation
- **AND** this SHALL be reportable even when no check is failing, since a
  not-provisioned browser is not a check failure

#### Scenario: The browser is present

- **WHEN** the provisioned browser is present and executable
- **THEN** `celilo system doctor` SHALL report it, with its version

#### Scenario: Fonts are reported alongside the browser

- **WHEN** `celilo system doctor` reports the browser
- **THEN** it SHALL verify the provisioned executable directly — that it exists,
  is executable, and reports a version — rather than asking the browser client
  which executable it would use
- **AND** it SHALL also report whether a text font is available
- **AND** the operator SHALL thereby be able to tell whether a retained screenshot
  will contain legible text
