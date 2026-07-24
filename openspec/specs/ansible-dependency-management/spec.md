# Ansible Dependency Management

## Purpose

Ansible playbooks depend on external collections (e.g. `community.general`,
`ansible.posix`) that are installed globally and cannot be versioned
side-by-side. Celilo manages these collection dependencies automatically:
modules declare their required collections in the manifest, celilo merges all
imported modules' requirements and detects version conflicts at import time
(never at playbook runtime), installs compatible versions via `ansible-galaxy`,
verifies their integrity, and generates reference documentation.

## Requirements

### Requirement: Modules declare Ansible collection dependencies

A module manifest SHALL be able to declare its required Ansible collections
under an `ansible.collections` section. Each declaration SHALL include a
collection `name` (namespace.name) and a `version` constraint, and MAY include
`modules_used` and a human-readable `reason`. Version constraints SHALL support
minimum (`>=X.Y.Z`), range (`>=X.Y.Z,<A.B.C`), and exact-pin (`==X.Y.Z`) forms;
authors SHOULD prefer permissive minimums and add upper bounds only for known
breaking changes.

#### Scenario: A manifest declares a collection requirement

- **WHEN** a module manifest lists a collection under `ansible.collections` with
  a name and version constraint
- **THEN** celilo SHALL parse and validate the collection name format and the
  version-constraint syntax

### Requirement: Import-time dependency resolution

During `celilo module import`, celilo SHALL collect the Ansible collection
requirements of all already-imported modules together with the importing
module's requirements and resolve them before the module is written to the
database.

#### Scenario: Dependencies are resolved before the module is persisted

- **WHEN** a module is imported
- **THEN** celilo SHALL merge and resolve all collection requirements first
- **AND** SHALL persist the module and install collections only after resolution
  succeeds

### Requirement: Version constraint merging

Celilo SHALL merge multiple modules' constraints on the same collection by
computing the intersection of their allowed version ranges. Compatible minimums
and overlapping ranges SHALL merge to the tightest satisfying range.

#### Scenario: Compatible minimums merge

- **WHEN** one module requires `>=8.0.0` and another requires `>=9.0.0` for the
  same collection
- **THEN** the merged requirement SHALL be `>=9.0.0`

#### Scenario: Overlapping ranges merge to their intersection

- **WHEN** one module requires `>=8.0.0,<10.0.0` and another requires
  `>=9.0.0,<11.0.0`
- **THEN** the merged requirement SHALL be `>=9.0.0,<10.0.0`

### Requirement: Conflicts block import with a hard error

When merged constraints for a collection have no satisfying intersection, celilo
SHALL treat it as a conflict and fail the import with a clear, actionable error
that names the collection, each module's constraint, and resolution options.
There SHALL be no override flag to force past a conflict, and the already-imported
modules and database SHALL be left unchanged.

#### Scenario: A conflicting import is blocked

- **WHEN** an importing module requires `>=10.0.0` for a collection an existing
  module constrains to `>=8.0.0,<10.0.0`
- **THEN** celilo SHALL reject the import with an error naming the collection and
  both constraints
- **AND** the existing module and database state SHALL remain unchanged

### Requirement: Automatic collection installation

After resolution succeeds, celilo SHALL install or upgrade collections to satisfy
the merged requirements using `ansible-galaxy collection install`. Celilo SHALL
skip collections already installed at a satisfying version and SHALL surface
`ansible-galaxy` failures (e.g. network errors, missing tool) with actionable
guidance.

#### Scenario: An already-satisfied collection is not reinstalled

- **WHEN** a required collection is already installed at a version that satisfies
  the merged constraint
- **THEN** celilo SHALL NOT reinstall it

### Requirement: Checksum verification

After installing a collection, celilo SHALL verify its files against the SHA256
checksums in the collection's `MANIFEST.json`. A checksum mismatch SHALL fail the
import and report which file failed.

#### Scenario: A corrupted collection fails verification

- **WHEN** an installed collection's file does not match its manifest checksum
- **THEN** celilo SHALL fail the import and name the mismatched file

### Requirement: Dependency cache

Celilo SHALL maintain a cache recording each module's declared requirements and
each installed collection's resolved version and verification status, so that
redundant installs are skipped. The cache SHALL be updated when a module is
imported or removed, and SHALL be invalidated when a collection is manually
removed from disk.

#### Scenario: A re-import skips redundant installation

- **WHEN** a module is imported whose collections are already recorded as
  installed and verified in the cache
- **THEN** celilo SHALL skip reinstalling those collections

### Requirement: Generated dependency documentation

Even though collections are auto-installed, celilo SHALL generate per-module
reference documentation — a `requirements.yml` listing the collection names and
version constraints, and a `README.md` describing manual installation and
troubleshooting — so the generated Ansible project can be run outside celilo.

#### Scenario: Reference files accompany the generated project

- **WHEN** a module with collection dependencies is generated
- **THEN** the generated Ansible project SHALL include a `requirements.yml` and a
  `README.md` documenting those collections
