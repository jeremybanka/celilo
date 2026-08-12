## Why

`ISS-NNNN` ids came from a local YAML issue tracker retired on 2026-06-27 and
migrated into Forgejo. The tracker is gone; the serials it minted are not. They
survive in 767 references across 285 files, most of them in code comments
explaining *why* a line exists.

A serial conveys nothing. The operator's words: *these need names other than
serial numbers, because those mean nothing to me.*

The cost is measurable. `ISS-0104` is the rule "a module runs the copy of the
code it carries, not the central one." It cost a full day this week: a correct
one-line fix to `packages/capabilities` was tested four times against modules
still running their old bundled copy, and read as a failing fix each time. A
comment saying `ISS-0104` conveyed none of that. A comment saying "modules run
their bundled copy" would have ended it in minutes. That is the standard this
change is measured against: **would this name have saved the person who needed
it?**

## What Changes

Every `ISS-NNNN` reference in the working tree is replaced by a short readable
name plus the Forgejo issue number. Behaviour does not change anywhere.

### The format

A bare Forgejo number has exactly the same defect as a bare ISS serial, so the
**name leads and the number trails**:

| position | rendering | example |
|---|---|---|
| inside existing parentheses | `<name>, celilo#NNN` | `(source-based split-horizon, celilo#223)` |
| standalone in prose | `<name> (celilo#NNN)` | `blocked on modules run their bundled copy (celilo#173)` |
| the surrounding prose already names it | `celilo#NNN` alone | `// Source-based split-horizon (celilo#223): when the default…` |

The third row matters: roughly a third of sites already state the concept in the
adjacent sentence, and repeating it reads worse than the serial did. There the
name is already doing its job and only the traceable number is added.

Names are fixed per id in `reference/ISSUE_ID_MAP.md` — one canonical name each,
not re-invented per site — so a reader who meets the same name twice knows it is
the same issue.

### What is NOT rewritten

- **Commit messages and CHANGELOGs.** Immutable history.
- **Archived openspec changes** (`openspec/changes/archive/`, 5 files). These are
  a record of what was proposed at the time, not live documentation; rewriting
  them falsifies the record. They keep the original ids and are covered by the
  map.
- Two **opaque identifiers** that only look like references: a sentinel string
  value in `e2e/tests/migration-restore.test.ts`, and a real worktree directory
  name. Renaming either would change a value, not a reference.

These are why the map is a permanent document rather than scaffolding deleted at
the end.

### Provenance

Forgejo issue numbers are a **different number space** — `ISS-0104` is `celilo#173`, not `celilo#104`. Every one of the 97 mappings was recovered from
the `Migrated from **ISS-NNNN**` footer on the Forgejo issue and independently
cross-checked against the title recorded in the retired YAML file in git history
(`git show 2f7abf1f^:v2/issues/...`). Both sources agree on all 97; none was
taken from a fuzzy full-text search hit.

## Impact

- 767 references, 285 files, 97 distinct ids.
- No behaviour change. One real code coupling exists and is handled explicitly:
  `packages/e2e/src/vantage.test.ts` asserts `toThrow(/ISS-0101/)` against a
  message built in `packages/e2e/src/vantage.ts`; the message and the assertion
  move together.
- Shipped as two reviewable PRs rather than one 285-file diff — a diff that
  large cannot be reviewed, and this change's whole risk is a replacement
  landing somewhere it should not.
- Docs-and-comments only, so each PR carries an empty changeset.
