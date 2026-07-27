## ADDED Requirements

### Requirement: Documentation pages published on the website

The celilo website SHALL publish first-class documentation (guides and references) as a
`docs` content collection, rendered at `/docs/<slug>`, so that reference material is
readable by humans rather than encoded as behavioral specs.

#### Scenario: A doc page renders

- **WHEN** a documentation entry with slug `module-development-guide` exists in the `docs` collection
- **THEN** the site SHALL render it at `/docs/module-development-guide`
- **AND** it SHALL appear in the docs index/navigation

### Requirement: Docs collection has a typed schema

Each documentation entry SHALL declare front-matter validated by a schema (at least a
title and description), so pages have consistent metadata for the index and navigation.

#### Scenario: Entry missing required front-matter fails the build

- **WHEN** a docs entry omits a required schema field (e.g. `title`)
- **THEN** the site build SHALL fail with a schema validation error

### Requirement: Migrated docs are reader-oriented

Migrated documentation SHALL be edited for a reader audience: internal status headers,
"related files" lists, and retrospective/changelog prose SHALL be removed, and celilo
terminology rules SHALL be applied (zone-role language with no literal subnet pinned to
a zone; the intended sense of `internal` named explicitly).

#### Scenario: Terminology normalized on migration

- **WHEN** a source doc pins a literal subnet to a zone role or uses `internal` ambiguously
- **THEN** the published page SHALL use the zone role (not the literal) and name which
  sense of `internal` is meant
