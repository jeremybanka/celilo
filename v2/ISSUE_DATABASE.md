# Issue Database — Tracked Tech-Debt, Audits & Design Defects

## Status

**Accepted.** Schema and conventions below are settled (sequential `ISS-NNNN`
ids; no `owner:` field while single-maintainer; no build-bus emit on resolve).
The `v2/issues/` directory is seeded with the first issues.

## Context

Code review keeps surfacing the same *class* of problem in more than one place:
a hand-rolled type that should come from codegen, a loose `string` that should
be a literal union, a "best-effort, don't crash" code path that hides a real
failure. Fixing the one instance in front of us loses the pattern — the next
instance ships unnoticed, and we never do the sweep.

We already have `KNOWN_TEST_FAILURES.md` (transient, must-be-empty) and the v2
design docs (forward-looking architecture). Neither is the right home for
"there is a recurring defect pattern across the codebase; here is the audit and
the definition of done." That is what this database is for.

## What it is

A directory of YAML files — one file per issue — at `v2/issues/`. Plain text,
git-tracked, greppable, reviewable in a PR. No service, no database, no tooling
required to read or write one. Tooling (a `celilo issue` surface, build-bus
emission on resolve) can come later; the file format is the contract.

```
v2/
  ISSUE_DATABASE.md          ← this file (schema + index)
  issues/
    ISS-0001-hand-rolled-hook-types.yaml
    ISS-0002-string-vs-literal-union.yaml
    ...
```

## Schema

Every issue is one YAML file. Filename is `ISS-NNNN-<kebab-slug>.yaml` where
`NNNN` is the zero-padded sequential id (the id is the source of truth; the slug
is for humans skimming the directory).

```yaml
id: ISS-0001                  # zero-padded, sequential, immutable once assigned
title: One-line summary        # imperative mood ("Replace hand-rolled hook types")
status: open                   # open | in-progress | resolved | wontfix
category: tech-debt            # tech-debt | bug | design | policy | docs | codegen
severity: medium               # low | medium | high — operator/maintainer impact
created: 2026-06-02            # ISO date, absolute (never "yesterday")
tags: [types, hooks]           # free-form, for cross-cutting grep

summary: |
  What the problem is and WHY it matters. Two or three sentences. The reader
  should understand the defect class without opening any source file.

scope: |
  For audit issues: where to look and what pattern to grep for. Concretely
  enough that someone other than the author could run the sweep. Name files,
  symbols, regexes.

acceptance:                    # definition of done — checkable, not aspirational
  - Every <pattern> replaced with <fix>
  - `bunx tsc --noEmit` green
  - No new instances can be introduced (lint rule / test / CI gate added)

related:
  docs: [v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md]
  issues: [ISS-0005]

notes: |
  Optional running log. Append-only; newest last. Record decisions, dead ends,
  partial progress. This is where "we tried X, it didn't work because Y" lives.
```

### Field rules

- **`id`** — assigned once, never reused, never renumbered. Deleting an issue
  means setting `status: wontfix` with a `notes:` explanation, not removing the
  file. History stays legible.
- **`status`** — `open` (not started) → `in-progress` → `resolved` | `wontfix`.
  A `resolved` issue stays in the directory (it is the record of the sweep and
  its DoD); archive only if the directory gets noisy, and then to
  `v2/issues/archive/`.
- **`severity`** — impact on a maintainer or operator, not effort. A one-line
  fix that prevents a silent production failure is `high`.
- **`acceptance`** — the bar that closes the issue. For audit-style issues the
  last criterion should almost always be a *gate that prevents recurrence*
  (a lint rule, a test, a CI step) — otherwise the pattern grows back.
- **`related`** — link to design docs that own the relevant architecture and to
  sibling issues. Use `[[v2/...]]` wiki-links in prose; plain paths in YAML.

## Lifecycle

1. **File** — code review (or a Claude session) spots a recurring pattern.
   Write the YAML, assign the next id, commit it. Filing is cheap and
   encouraged; a filed issue is better than a forgotten one.
2. **Work** — flip to `in-progress`, do the sweep, append to `notes:`.
3. **Close** — flip to `resolved` once every `acceptance:` box is true,
   including the recurrence gate. Reference the commit/PR in `notes:`.

## Conventions

- One *defect class* per issue, not one *instance*. "Replace the hand-rolled
  type in `on-system-event.ts`" is not an issue; "Hand-rolled hook dep types
  across all modules should come from codegen" is.
- Issues describe *what and why*; the fix's *how* lives in the commit and, when
  architectural, in a v2 design doc the issue links to.
- Keep them short. An issue that needs a page is probably a design doc with an
  issue pointing at it.

## Related

- [[v2/V2_ROADMAP.md]] — where this sits among the v2 efforts.
- `apps/celilo/KNOWN_TEST_FAILURES.md` — transient test failures (must be empty);
  distinct from this database, which tracks durable defect *classes*.
