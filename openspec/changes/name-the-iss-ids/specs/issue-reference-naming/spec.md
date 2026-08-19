## ADDED Requirements

### Requirement: An issue reference names the concept before it cites the number

A reference to a tracked issue in the working tree SHALL lead with a short
readable name and trail with the Forgejo issue number. A bare number has exactly
the same defect as the retired `ISS-NNNN` serial it replaced: it conveys nothing
to the reader who has to act on it.

Three renderings, chosen by where the reference sits:

| position | rendering | example |
|---|---|---|
| inside existing parentheses | `<name>, celilo#NNN` | `(source-based split-horizon, celilo#223)` |
| standalone in prose | `<name> (celilo#NNN)` | `blocked on modules run their bundled copy (celilo#173)` |
| the surrounding prose already names it | `celilo#NNN` alone | `// Source-based split-horizon (celilo#223): when the default…` |

The third rendering is not an exception granted for brevity. Where the adjacent
sentence already states the concept, repeating the name reads worse than the
serial did; the name is already doing its job and only the traceable number is
added.

The standard a name is measured against: **would this name have saved the person
who needed it?** `ISS-0104` cost a full day — a correct one-line fix to a shared
package was tested four times against modules still running their old bundled
copy and read as a failing fix each time. "Modules run their bundled copy" would
have ended it in minutes.

#### Scenario: A comment cites an issue

- **WHEN** a code comment explains why a line exists by reference to a tracked issue
- **THEN** it SHALL carry a readable name for the issue alongside the number
- **AND** SHALL NOT cite a bare serial or a bare number

#### Scenario: The surrounding prose already names the concept

- **WHEN** the sentence containing the reference already states the concept
- **THEN** the reference SHALL be the number alone, without repeating the name

### Requirement: One canonical name per issue, recorded in a permanent map

Each issue SHALL have exactly one name, recorded in `reference/ISSUE_ID_MAP.md`
and reused at every site. A name re-invented per site defeats the purpose: a
reader who meets the same name twice SHALL be able to conclude it is the same
issue.

The map SHALL also carry the retired-serial-to-Forgejo-number correspondence.
These are DIFFERENT number spaces — `ISS-0104` is `celilo#173`, not `celilo#104`
— so a mapping SHALL be recovered from the `Migrated from ISS-NNNN` footer on the
Forgejo issue and cross-checked against the title recorded in the retired tracker
in git history. A mapping SHALL NOT be taken from a fuzzy full-text search hit.

The map is a permanent document, not scaffolding deleted when the rename lands,
because the references it explains persist in places the rename does not reach.

#### Scenario: The same issue is cited in two files

- **WHEN** two unrelated files reference the same issue
- **THEN** both SHALL use the name recorded in the map

#### Scenario: A serial is resolved to a Forgejo number

- **WHEN** an old `ISS-NNNN` serial is encountered
- **THEN** it SHALL resolve through the map, and SHALL NOT be assumed to equal the
  Forgejo number with the same digits

### Requirement: Records of the past are not rewritten

The rename SHALL NOT touch anything whose value is that it records what was true
at the time:

- **Commit messages and CHANGELOGs** — immutable history.
- **Archived openspec changes** — a record of what was proposed then, not live
  documentation. Rewriting them falsifies the record. They keep their original
  ids and are reachable through the map.
- **Opaque identifiers that only look like references** — a sentinel string value
  in a test, a real worktree directory name. Renaming either changes a value, not
  a reference.

A reference that is load-bearing in code SHALL move together with what asserts it:
a test matching an error message on an id, and the message that builds it, change
in the same commit or neither does.

#### Scenario: An archived change keeps its serials

- **WHEN** the rename runs over the tree
- **THEN** files under the openspec archive SHALL be unchanged

#### Scenario: A sentinel value is not a reference

- **WHEN** a string that matches the serial pattern is a value rather than a
  citation
- **THEN** it SHALL be left alone

#### Scenario: An asserted error message changes with its assertion

- **WHEN** an error message carrying an id is renamed
- **THEN** the test asserting on that message SHALL change in the same commit
