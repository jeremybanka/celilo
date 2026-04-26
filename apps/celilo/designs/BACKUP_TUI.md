# Backup TUI

## Context

Backups in celilo today are command-driven: `celilo backup create`,
`backup list`, `backup restore`, `backup delete`, `backup name`,
`backup prune`, `backup import`. Each operation needs the user to
remember which module/backup IDs are involved, look them up via
`backup list`, copy-paste long IDs, and re-run.

This is fine for scripting but the wrong shape for the actual
backup workflow, which is browsing-and-acting:

> "What did I take recently? Are any of them old enough to delete?
> Did the lunacycle backup from yesterday work? Can I restore the
> homebridge backup from last week?"

The audit TUI proved that a lazygit-style multi-pane interactive
view drastically improves these "browse, drill, act" workflows.
The same shape — Summary / List / List-of-list / Detail / Command-
log + actions on selection — fits backup management cleanly.

## User's Vision

`celilo backup --tui` opens an interactive 5-pane TUI for backup
management. Layout mirrors `system audit --tui` so users build one
mental model that transfers between commands:

- **Pane 1 — Summary.** Total backups, total disk used, count by
  module, oldest/newest, retention policy summary, last successful
  prune timestamp.
- **Pane 2 — Modules.** One row per module with at least one backup.
  Severity-style icons for "fresh" (recent), "stale" (past
  schedule), "missing" (no backup ever recorded). Selectable.
- **Pane 3 — Backups.** Backups for the module selected in pane 2.
  Newest first. Shows: timestamp, size, name (if set), exit-status
  hint, schema version.
- **Pane 4 — Detail.** Metadata of the backup selected in pane 3:
  full ID, storage destination, name, created-at, size, module
  version, schema version, checksum/integrity status if known.
- **Pane 5 — Command log.** Same read-only log as the audit TUI —
  every action (restore, delete, rename, create, prune) streams
  here.

Actions on a selected backup (drilled into Findings/Detail):
- `n` — rename (modal, single-line).
- `d` — delete (confirmation modal).
- `R` — restore (confirmation modal — destructive on the target
  module).
- `c` — create new backup for the focused module.
- `p` — prune the focused module by retention policy (confirmation
  + dry-run option).

Re-uses everything we built for the audit TUI: the layout grid, the
keymap, the modals, the spawn helper, the clipboard, the theme
toggle, the mouse-click-to-focus.

### Reference layout

```
┌─────────────────────────┐  ┌───────────────────────────────────┐
│ 1   Summary             │  │ 4   Detail                        │
│  35 backups · 4.2 GB    │  │                                   │
│  oldest: 32d ago        │  │  homebridge — 2026-04-25 14:22    │
│  newest: 3h ago         │  │  size: 18.4 MB                    │
└─────────────────────────┘  │  storage: local (/var/lib/...)    │
┌─────────────────────────┐  │  module version: 1.2.3            │
│ 2  Modules              │  │  name: pre-config-tweak           │
│ ▶ homebridge (8)        │  │  status: ✓ verified               │
│   lunacycle (12)        │  └───────────────────────────────────┘
│   caddy (4)             │
│   authentik (11)        │  ┌───────────────────────────────────┐
└─────────────────────────┘  │ 5   Command log                   │
┌─────────────────────────┐  │                                   │
│ 3  Backups · homebridge │  │                                   │
│ ▶ 3h ago  18.4 MB ✓     │  │                                   │
│   1d ago  17.9 MB ✓     │  │                                   │
│   3d ago  17.5 MB ✓     │  │                                   │
└─────────────────────────┘  └───────────────────────────────────┘
  Restore: R · Delete: d · Rename: n · New: c · Prune: p · Back: <esc>
```

## Design Decisions

### D1. Reuse the audit TUI infrastructure

Same Ink + React stack, same `tui/` directory, same five-pane
layout primitives, same modal pattern, same theme system, same
mouse-to-focus, same clipboard. The shared code lives in
`apps/celilo/src/cli/tui/` already; the backup TUI mounts a
different top-level component (`BackupTui`) with its own state
reducer.

Deliberately *not* abstracting the layout into a generic
"five-pane TUI" framework yet — two concrete uses isn't enough
signal to know what the abstraction should look like. Copy first,
extract on the third.

<!-- COMMENT: ok with a copy of the layout primitives, or do you
want a `tui/layout/` shared module up front? -->

### D2. Pane 2 is modules, pane 3 is per-module backups

The natural hierarchy is module → backup, not backup → module.
Backups grouped by module mirrors how the user thinks about them
("the homebridge backups") and how the existing `backup list
<module-id>` filter already works.

A flat "all backups across all modules" view is also useful — say
the user wants to see what was created today across the whole
system. That's reachable by selecting a "* All modules" pseudo-row
at the top of pane 2.

<!-- COMMENT: confirm the "* All modules" pseudo-row design vs. a
separate flat-list view (e.g. a `f` toggle to flatten). -->

### D3. Action keys

| Key | Action | Modal? |
| --- | --- | --- |
| `R` | Restore selected backup | Yes — destructive |
| `d` | Delete selected backup | Yes — confirmation |
| `n` | Rename selected backup | Yes — input |
| `c` | Create new backup for focused module | No — fires immediately |
| `p` | Prune focused module by retention policy | Yes — shows dry-run output, confirm to apply |

Plus the audit-TUI globals: `1`–`5` jump panes, Enter drill, Esc
back, j/k arrows, Tab cycle, `t` theme, `?` help, `q` quit, `R`…

Wait — `R` collides between "re-audit" (audit TUI global) and
"restore" (backup TUI action). They're in different TUIs so the
collision is contextual, but `R` for "restore" is the lazygit
convention that users will expect. The backup TUI uses `R` for
restore; there's no re-audit concept here, so no actual collision.

<!-- COMMENT: confirm `R` for restore is the right key. Lazygit uses
it for "rebase" / "reset" but git-clients vary. Other options:
`r` (currently overloaded with the audit's "remediate"), `Enter`
(but Enter is drill-in). I'll go with `R`. -->

For the keybar's right-side globals, the backup TUI shows
`r refresh · t theme · ? help · q quit` — `r` lowercase is "refresh
the backup list" since there's no "re-audit" concept here.

<!-- COMMENT: ok with `r` for refresh? Backups don't autopoll, so
the user occasionally needs to re-list to see new ones from cron
or another shell. -->

### D4. Restore is dangerous — extra confirmation

Restoring a backup overwrites the live module's data. A single
keystroke `R` + Enter would let a tired user wipe production.

The confirmation modal asks the user to **type the module ID** to
confirm — same pattern as `terraform destroy`'s safety prompt or
GitHub's "delete repository" flow. Esc cancels.

```
┌────────────────────────────────────────┐
│ Restore homebridge backup?             │
│                                        │
│ This will overwrite the running        │
│ homebridge instance with the contents  │
│ of this backup (2026-04-25 14:22).     │
│                                        │
│ Type "homebridge" to confirm:          │
│ > _                                    │
│                                        │
│ Run: <enter> · Cancel: <esc>           │
└────────────────────────────────────────┘
```

Delete and prune use a simpler `Y`/`n` modal — they don't touch
running services, only stored backup blobs.

<!-- COMMENT: confirm the type-the-module-id pattern for restore. -->

### D5. Pane 3 columns

Each backup row is a single line, fits in pane 3's width. From
left: relative timestamp, size, status icon. The full timestamp,
storage path, name, and other metadata appear in pane 4 when the
row is selected.

```
▶ 3h ago  18.4 MB ✓ pre-config-tweak
  1d ago  17.9 MB ✓
  3d ago  17.5 MB ✓
```

Status icon:
- `✓` green — verified (checksum + manifest match)
- `?` yellow — never verified
- `×` red — verification failed

<!-- COMMENT: what verification do we currently do? If we don't
checksum on read, "verified" needs a separate `v` key to verify
on demand, and the icon defaults to `?`. -->

### D6. Pane 1 banner when nothing selected

When Pane 1 (Summary) has focus, the Detail pane (4) renders a
banner — same shape as the audit TUI's banner. Content: ASCII
"backups" wordmark, brief description ("manage celilo backups
across modules and storage destinations"), link to the runbook,
copyright.

Reuses the `wrap.ts` and ASCII pattern already in `tui/`.

### D7. Empty-state celebration

When the user has zero modules with backups, Pane 2 shows:

> 📦 No backups yet — press `c` on a module to create one.

When viewing a module that has no backups (selected in pane 2 but
filtered to zero backups), Pane 3 shows the same hint scoped to
that module.

This is the inverse of the audit TUI's "inbox-zero" celebration —
a backups-empty state isn't a *good* state, it's a "you should
probably do something" state.

<!-- COMMENT: agree that backups-empty is a nudge, not a celebration?
If you'd rather have a celebration when "all modules have a fresh
backup," that's the dual case. We can add both. -->

### D8. Background prune as a separate, opt-in operation

`backup prune` is destructive on a per-module basis. The TUI
exposes it via `p` on a focused module, NOT as an automatic
background sweep on TUI launch. The user invokes prune
deliberately; the modal first runs `--dry-run` to show what would
go, then asks for confirmation to apply.

<!-- COMMENT: alternative: `prune --dry-run` runs automatically on
TUI launch and surfaces "X stale backups" in the Summary pane,
linkable to the prune modal. Less work for the user but more
"the TUI did something I didn't ask for." Up to you. -->

### D9. Defer storage management

Storage destinations (`celilo backup storage add/list/remove`) are
a related but separate concept. Cluttering this TUI with storage
management would dilute the "manage your backups" focus. A
follow-up `celilo backup storage --tui` (or a sibling pane) can
come later.

For now: pane 4 shows the storage destination ID/path of the
selected backup as read-only metadata. Editing storage
destinations stays on the command line.

### D10. Defer multi-select / bulk operations

A V1 TUI supports operations on the *selected* backup (one at a
time). Multi-select for bulk delete is a real ask but adds
selection-state complexity that doesn't fit cleanly into the
existing reducer shape. Punt to V2.

### D11. Live refresh

The backup TUI doesn't autopoll. After every action (create,
delete, rename, prune), the TUI re-loads the affected module's
backup list. Manual `r` keypress also re-loads everything.

A future "watch mode" could file-watch the backup directory but
that's out of scope.

## Implementation Plan

Three phases. Each is independently mergeable.

### Phase 1 — Skeleton with fixture

- New `apps/celilo/src/cli/tui/backup-tui.tsx` + `backup-state.ts`
  paralleling the audit TUI files.
- Five-pane layout reusing the existing `computeLayout` and
  wrappers.
- Hard-coded fixture data: a few modules + backups.
- Implement keymap: 1–5 / Tab / arrows / j/k / Enter / Esc / `?` /
  `q`. Selection model identical to audit TUI (composite ID,
  scroll window).
- Wire `celilo backup --tui` flag in `command-registry.ts` and
  `commands/backup.ts`.

### Phase 2 — Live backup data + refresh

- Replace fixture with calls to the existing backup-list APIs.
- Implement `r` (refresh) — reload module + backup data.
- Wire selection model to drive Pane 4 detail rendering.
- Banner + empty-state nudge.

### Phase 3 — Actions: restore, delete, rename, create, prune

- Modal stack: restore confirmation, delete confirmation, rename
  input, prune dry-run + apply.
- Spawn helpers reuse `tui/spawn.ts`.
- Each action streams output into Pane 5 command log.
- After an action exits 0, re-load the affected module's backups.

## Testing Strategy

**Unit tests** (`*.test.ts`):
- `backup-state.ts` reducer — selection, drill-in, modal
  transitions, post-action re-load merging.
- Aggregator helpers (group backups by module, sort newest-first).

**Component tests** (`*.test.tsx` via `ink-testing-library`):
- Empty state renders the nudge.
- Selecting a module updates pane 3.
- `R` opens restore modal pre-filled with the module ID prompt.
- Modal escape clears state.

**Integration test** (`test-integration/backup-tui.test.ts`):
- Mount full TUI against an isolated DB seeded with fixture
  backups (using the same `setupIntegrationTest` harness as the
  rest of the integration tests).
- Drive keypresses through `ink-testing-library`'s `stdin.write`.
- Cover: list → drill → rename → re-list → delete → re-list. (No
  real restore — that touches host state.)

**Manual QA matrix**: same as audit TUI (Terminal.app, iTerm2, ssh
from iPad, tmux, 80-col vs 200-col).

## Critical Files

**New:**
- `apps/celilo/src/cli/tui/backup-tui.tsx` — top-level component
- `apps/celilo/src/cli/tui/backup-state.ts` — reducer + hook
- `apps/celilo/src/cli/tui/panes/backup-summary.tsx`
- `apps/celilo/src/cli/tui/panes/backup-modules.tsx`
- `apps/celilo/src/cli/tui/panes/backup-list.tsx`
- `apps/celilo/src/cli/tui/panes/backup-detail.tsx`
- (CommandLogPane reused as-is from audit TUI)
- `apps/celilo/src/cli/tui/modals/restore.tsx`
- `apps/celilo/src/cli/tui/modals/delete-backup.tsx`
- `apps/celilo/src/cli/tui/modals/rename-backup.tsx`
- `apps/celilo/src/cli/tui/modals/prune-backup.tsx`
- Per-file `*.test.tsx` test files
- `apps/celilo/test-integration/backup-tui.test.ts`

**Modified:**
- `apps/celilo/src/cli/commands/backup.ts` — add `--tui` flag
  branching into `renderBackupTui`
- `apps/celilo/src/cli/command-registry.ts` — register `--tui`
- `apps/celilo/src/cli/completion.ts` — add `--tui` to backup
  completions

**Reference (read, don't modify):**
- `apps/celilo/src/services/backup-create.ts` — backup creation
- `apps/celilo/src/services/backup-restore.ts` — restore
- `apps/celilo/src/services/backup-metadata.ts` — list + metadata
- `apps/celilo/src/cli/tui/audit-tui.tsx` — layout reference

## Future Work

- **Storage management TUI** — sibling pane or `--tab=storage`.
- **Bulk multi-select** — `Space` to mark, bulk delete/restore.
- **Live watch mode** — file-watch backup dir + auto-refresh.
- **Cross-module restore preview** — show what files/services
  would be touched before applying.
- **Backup verification on demand** — `v` key triggers checksum
  re-compute + manifest match.
- **Search / filter** — `/` to filter backup list by name/date.
- **Diff view** — compare two backups of the same module side by
  side.
