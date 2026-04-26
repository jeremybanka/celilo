# System Audit TUI

## Context

`celilo system audit` (CELILO_UPDATE Phase 1) currently dumps every
finding to stdout as a flat list. On a real deployment that's many
screens of mixed-severity entries, with the eye-grabbing details (a
Terraform variable error, a capability ABI mismatch, a stale backup)
drowned in the scrollback. The static report is correct, scriptable
via `--json`, and great for cron — but for a human sitting at a
terminal trying to *understand* what's drifting and *act on it*, it's
hard to navigate.

The next user-experience win is a TUI that surfaces a one-glance
verdict, lets the user drill from category → individual finding,
and offers a one-keypress path to run the suggested remediation
command without leaving the report.

## User's Vision

A lazygit-style multi-pane TUI invoked as `celilo system audit --tui`,
matching the [reference mockup](#reference-mockup). Five always-visible
panes, three on the left (stacked) and two on the right (stacked):

- **Pane 1 — Summary (top-left).** Verdict at a glance (READY /
  DRIFT / BLOCKED), counts per severity, audit timestamp.
- **Pane 2 — Categories (middle-left).** One line per drift
  category with a severity icon and finding count (e.g. `× BLOCKED ·
  capability_abi (1)`). Selectable.
- **Pane 3 — Findings (bottom-left).** Specific findings within
  the category currently selected in pane 2. Updates live as pane 2's
  selection changes.
- **Pane 4 — Detail (top-right).** Message, details, and the
  pre-filled remediation command for the finding currently selected
  in pane 3.
- **Pane 5 — Command log (bottom-right).** Read-only scrolling log
  of every remediation command run during the session, with timestamps
  and exit codes.

Navigation matches lazygit: Enter drills in (focus moves down/right),
Esc steps back, `1`–`5` jump to a specific pane. A context-sensitive
keybinding bar at the bottom of the screen always shows what's
available from the focused pane (e.g. `Cancel: <esc> | More info:
<enter> | Remediate: r`).

### Reference mockup

```
┌─────────────────────────┐  ┌───────────────────────────────────┐
│ 1   Summary             │  │ 4   Custom ACME CA directory URL  │
│                         │  │     (e.g., for Pebble test server)│
│  BLOCKED                │  │                                   │
│  1 blocked, 4 drift     │  │  → celilo module config set caddy │
└─────────────────────────┘  │      acme_ca <value>              │
┌─────────────────────────┐  │                                   │
│ 2                       │  └───────────────────────────────────┘
│  × BLOCKED · capability │
│    _abi (1)             │  ┌───────────────────────────────────┐
│  ▲ DRIFT  · backups (1) │  │ 5   command log                   │
│ ▶▲ DRIFT  · module_     │  │                                   │
│    configs (3)          │  │                                   │
└─────────────────────────┘  │                                   │
┌─────────────────────────┐  │                                   │
│ 3                       │  │                                   │
│   greenwave: port_fwds  │  │                                   │
│   iptables: nat_rules   │  │                                   │
│ ▶ caddy: acme_ca unset  │  │                                   │
└─────────────────────────┘  └───────────────────────────────────┘
  Cancel: <esc> | More info: <enter> | Remediate: r
```

## Design Decisions

### D1. Framework: Ink

Ink (`github.com/vadimdemedes/ink`) is React-for-the-terminal. It's
the most active TS-ecosystem TUI framework, runs cleanly under Bun,
and is what Claude Code, GitHub Copilot CLI, Cloudflare Wrangler,
and Gatsby use for their interactive surfaces.

Why Ink over alternatives:
- **vs. blessed/blessed-contrib** — blessed is older, imperative,
  unmaintained for years. Ink is reactive (matches our data model:
  audit runs, state updates, panes re-render).
- **vs. terminal-kit** — terminal-kit is lower-level. We'd write
  more pane/focus/keymap plumbing ourselves.
- **vs. raw escape codes** — bespoke layout logic across five panes
  with focus and scrolling is a multi-week rabbit hole.

Cost: adds `ink`, `react`, and a couple of community components
(`ink-text-input`, `ink-spinner`) as deps. Bundle weight is the main
concern — Ink + React adds ~1MB to the CLI install. Acceptable for
a developer tool. The TUI mode is opt-in (`--tui`), so the cost is
only paid when used.

### D2. Opt-in via `--tui` flag (V1); auto-detect later

V1: `celilo system audit` keeps printing the static report. `celilo
system audit --tui` enters the TUI. This is the safest rollout —
existing users, scripts, and CI runs see no change.

V2 (separate PR): when stdout is a TTY *and* no `--json` flag is
present, auto-default to TUI. Add `--no-tui` to opt out. Defer this
until V1 has soaked.

### D3. Five stacked panes, not a tree

The earlier design proposed an expandable tree on the left. The
revised model — closer to lazygit's panel system — is five
always-visible panes. The user is never staring at a collapsed tree
trying to remember which categories to expand; the relevant
specific findings are visible the moment a category is selected.

Layout:

```
left column (stacked)        right column (stacked)
  1  Summary                   4  Detail
  2  Categories                5  Command log
  3  Findings (drill of 2)
```

Pane 2 is the category list (one row per `DriftCategory` that has at
least one finding). Pane 3 is *driven by* pane 2's selection: when
pane 2 highlights `module_configs`, pane 3 lists the individual
findings tagged with that category. No expand/collapse — just a
linked-selection model. Pane 3 stays in sync with pane 2 even when
focus is elsewhere.

### D4. Right-pane content varies by selection

- **Pane 4 (Detail):**
  - **Finding selected:** message (bold first line), details (mono),
    pre-filled remediation command on its own line prefixed `→`,
    subject + code in a faint footer.
  - **No finding selected (cold start with empty pane 3):**
    category-level summary (count, severity breakdown, brief
    category description).
- **Pane 5 (Command log):** read-only. Empty at start. Each
  remediation run appends:
  - a separator + timestamp header (`─── 14:23:51 · celilo module
    config set caddy acme_ca https://… ───`)
  - the streamed stdout/stderr lines
  - a footer with exit code (`exit 0` in green, non-zero in red)
  - Capped at 1000 lines total; oldest lines fall off.

Both right-side panes are independently scrollable via arrow keys,
`j`/`k`, and `PageUp` / `PageDown` when focused.

### D5. Remediation as a modal dialog, not an inline shell

There is no interactive shell. Remediation is triggered by `r` on a
selected finding (pane 3 focused) and runs through a modal flow that
matches lazygit's commit-modal pattern:

1. User selects a finding in pane 3.
2. User presses `r`.
3. A centered modal appears with the finding's pre-filled
   `celilo` command on a single-line input. The cursor lands on the
   first `<value>` placeholder if one exists; otherwise at the end
   of the line.
4. User edits the command in place.
5. **Enter** → run the command. The modal closes immediately;
   stdout/stderr stream into pane 5; pane 5 scrolls into view if
   not already focused.
6. **Esc** → close the modal without running.

Each finding has exactly one remediation (true across all eight
drift categories), so a single trigger key per finding is enough —
no need for a "remediate all" path or per-category aggregation.

After a command exits 0, the post-remediation prompt (D6) appears.
After a non-zero exit, no prompt — the user reads the log and
decides what to do.

### D6. Re-running the audit

Re-audit is bound to `R` (shift-r) — `r` is reserved for
remediation. Pressing `R` re-runs `runAudit` with the same
dependencies the command originally constructed and shows an
`<Spinner>` over pane 1 (Summary) until results return. Selection
state (which category in pane 2, which finding in pane 3) is
preserved by `(category, code, subject)` tuple where possible — if
the finding is gone after re-audit, fall back to "select the first
finding in the first category."

After a remediation command in pane 5 exits 0, pop a small modal:

```
Audit may be stale. Re-run? [Y/n]
```

`Y` (or Enter) → re-run the audit, dismiss the dialog when complete.
`n` (or Esc) → dismiss; the user can press `R` later. This matches
lazygit's pattern of post-action confirmations (e.g. when conflicts
are resolved).

### D7. Keymap

| Key | Action |
| --- | --- |
| `↑` `↓` / `j` `k` | Move selection within focused pane |
| `Enter` | Drill in (move focus down the panel chain) |
| `Esc` | Step back (move focus up the panel chain, or quit from pane 1/2) |
| `Tab` / `Shift-Tab` | Cycle focus across panes |
| `1` / `2` / `3` / `4` / `5` | Jump to specific pane |
| `r` | Remediate (open modal for selected finding) |
| `R` | Re-run audit |
| `?` | Toggle keymap help overlay |
| `q` | Quit |
| `Ctrl-C` | Quit |

Notes:
- **Space is unbound.** Reserved deliberately to avoid accidental
  triggers; the project may use it later if a meaningful per-pane
  action emerges.
- **Vim motions:** `j`/`k` for vertical movement everywhere a list
  is shown. No command-mode (`:`), no search (`/`) in V1.
- **Drill-in flow** (Enter pressed):
  - Pane 2 (Categories) → Pane 3 (Findings)
  - Pane 3 (Findings) → Pane 4 (Detail)
  - Pane 4 (Detail) → no-op (or scroll, if input is being interpreted)
- **Esc flow** (mirror of drill-in):
  - Pane 4 → Pane 3
  - Pane 3 → Pane 2
  - Pane 2 → quit (with confirmation if a command is currently running)
  - Pane 1 → quit
  - Pane 5 → Pane 4 (escape "down then over" if user got there via 5)

#### Context-sensitive bottom bar

A single-line bar at the bottom of the screen displays the
keybindings most relevant to the focused pane. Always-available keys
(`?`, `q`) are rendered faint on the right. Per-pane bindings:

| Focused pane | Bar contents (left-aligned) |
| --- | --- |
| 1 Summary | `Re-audit: R` |
| 2 Categories | `Drill in: <enter>` |
| 3 Findings | `Drill in: <enter> · Remediate: r · Back: <esc>` |
| 4 Detail | `Remediate: r · Back: <esc>` |
| 5 Command log | `Scroll: ↑↓ · Back: <esc>` |
| Modal (remediate) | `Run: <enter> · Cancel: <esc>` |
| Modal (re-audit prompt) | `Yes: Y/<enter> · No: n/<esc>` |

Right-aligned tail (always): `? help · q quit`.

### D8. Color and icons

| Severity | Icon | Color |
| --- | --- | --- |
| BLOCKED | `×` | Red |
| DRIFT | `▲` | Yellow |
| OK / category clean | `✓` | Green |

Selected line gets a reverse-video highlight (works in 8-color
terminals, matches lazygit). Pane 5 uses dim grey for headers /
exit-code lines and default color for command output.

Use Ink's native `<Text color="…">` props; no need to pull in
`chalk` directly.

### D9. Static-mode formatter unchanged

The existing `formatReport` in `system-audit.ts` is the canonical
non-TTY output. The TUI is a separate render path — same data, same
types. Don't migrate the static formatter to share code with the
TUI; the abstractions don't earn their keep, and the static path is
also what `--json` consumers fall back to in pipe contexts.

### D10. State held in a single audit-state hook

A single `useAuditState()` hook owns:
- the `SystemAuditReport` (and a separate `auditing: boolean` flag)
- the selected category ID (drives pane 3's contents)
- the selected finding ID within the current category (drives pane 4)
- the focused pane (`'summary' | 'categories' | 'findings' |
  'detail' | 'log'`)
- the modal state (`{ kind: 'remediate', cmd: string } | { kind:
  'reaudit-prompt' } | null`)
- the command log (array of `{ startedAt, cmd, lines, exitCode }`,
  capped to 1000 lines total)

Each pane is a pure component reading from this hook. No prop
drilling, no scattered `useState` across components. Modals are
rendered at the top level (above the pane grid) and read the same
hook.

## Implementation Plan

Three phases. Each is independently mergeable.

### Phase 1 — Five-pane skeleton with fixture data

- Add `ink`, `react`, `ink-text-input`, `ink-spinner` deps.
- Wire `--tui` flag in `system-audit.ts`. When set, hand off to
  `renderAuditTui(report)` instead of calling `formatReport`.
- Build the five-pane grid layout with a hard-coded fixture
  `SystemAuditReport`. Pane 5 is an empty placeholder.
- Implement the keymap from D7: arrow/j-k movement, `Enter` /
  `Esc` drill flow, `1`–`5` pane jumps, Tab cycling, `?` help
  overlay, `q` / `Ctrl-C` quit.
- Implement the context-sensitive bottom bar.
- Tests: snapshot tests for each pane component using
  `ink-testing-library`. Reducer unit tests for the navigation
  state machine.

### Phase 2 — Live audit + re-audit

- Replace fixture with the real `runAudit(deps)` call on TUI
  startup.
- Implement `R` to re-run; show `<Spinner>` over pane 1 during
  re-audit.
- Preserve selection state across re-runs by `(category, code,
  subject)`.
- Real summary counts in pane 1.
- Tests: integration test that mounts the TUI against a real
  isolated DB (via `setupIntegrationTest`), simulates keypresses,
  asserts pane contents.

### Phase 3 — Remediation modal + command log + post-run prompt

- Add the remediation modal (single-line input, prefilled,
  cursor-at-placeholder behavior).
- On modal Enter: spawn the command via `Bun.spawn`, stream
  stdout/stderr into pane 5 with timestamp header + exit-code
  footer. Cap at 1000 lines.
- On exit 0: open the re-audit prompt modal; on Y, re-run the
  audit (reusing Phase 2's path) and replace findings.
- Tests:
  - reducer unit tests for the modal state machine
  - integration test: select a finding, press `r`, assert modal
    contents; submit, assert pane 5 shows the streamed lines and
    the re-audit prompt appears

Out of scope (future):
- Real PTY-hosted shell.
- Auto-default to TUI on TTY (D2 V2).
- File watcher for live audit updates.
- Mouse support.
- Theme customization.

## Testing Strategy

**Unit tests** (`*.test.tsx`): each pane component rendered with
`ink-testing-library` against fixture data. Snapshot the output.
Verify keypresses mutate state correctly via the reducer.

**Integration test** (`test-integration/system-audit-tui.test.ts`):
mount the full TUI against an isolated DB seeded with known
findings (one BLOCKED, one DRIFT, one healthy module). Drive
keypresses through `ink-testing-library`'s `stdin.write`. Assert
on rendered frame snapshots:
- initial frame matches expected layout
- changing pane-2 selection updates pane 3
- `Enter` from pane 3 moves focus to pane 4
- `r` opens the remediation modal with the expected pre-filled
  command
- submitting the modal streams output into pane 5
- post-run re-audit prompt appears and updates findings on `Y`
- `R` from any pane re-runs and updates counts

**Manual QA matrix**:
- macOS Terminal.app, iTerm2 (full-color, full-Unicode)
- ssh from iPad to a Linux box (limited color, possibly limited
  Unicode)
- `tmux` session (resize handling)
- 80-col vs. 200-col widths

The remediation spawn is exercised by the integration test using a
test-only command (e.g. `celilo system audit --json`) so we don't
mutate state in the test.

## Critical Files

**New:**
- `apps/celilo/src/cli/tui/audit-tui.tsx` — top-level component
  + `renderAuditTui(report, deps)` entry point
- `apps/celilo/src/cli/tui/audit-state.ts` — `useAuditState` hook,
  reducer, types
- `apps/celilo/src/cli/tui/panes/summary.tsx`
- `apps/celilo/src/cli/tui/panes/categories.tsx`
- `apps/celilo/src/cli/tui/panes/findings.tsx`
- `apps/celilo/src/cli/tui/panes/detail.tsx`
- `apps/celilo/src/cli/tui/panes/command-log.tsx`
- `apps/celilo/src/cli/tui/modals/remediate.tsx`
- `apps/celilo/src/cli/tui/modals/reaudit-prompt.tsx`
- `apps/celilo/src/cli/tui/keybar.tsx` — context-sensitive bottom bar
- `apps/celilo/src/cli/tui/keymap.ts` — keymap registry + dispatch
- `apps/celilo/src/cli/tui/icons.ts` — severity → icon/color map
- `apps/celilo/src/cli/tui/spawn.ts` — wraps `Bun.spawn` for the
  remediation runner; streams lines into the command-log reducer
- `apps/celilo/src/cli/tui/*.test.tsx` — per-component tests
- `apps/celilo/test-integration/system-audit-tui.test.ts`

**Modified:**
- `apps/celilo/src/cli/commands/system-audit.ts` — add `--tui`
  branch that calls `renderAuditTui`
- `apps/celilo/src/cli/command-registry.ts` — register `--tui` flag
- `apps/celilo/src/cli/completion.ts` — add `--tui` to completions
- `apps/celilo/package.json` — add Ink + React deps
- `apps/celilo/docs/INDEX.md` — short note about TUI mode

**Reference (read, don't modify):**
- `apps/celilo/src/services/audit/types.ts` — `DriftFinding`,
  `SystemAuditReport`
- `apps/celilo/src/services/audit/index.ts` — `runAudit(deps)`
- `apps/celilo/src/cli/commands/system-audit.ts` — current
  static `formatReport`

## Future Work

- Auto-default to TUI on TTY (D2 V2).
- Mouse support (click pane to focus, click finding to select).
- Live updates: file-watch the celilo DB or registry for changes
  and offer to re-audit.
- One-key path from a finding to `system update --module <id>`
  for upgradeable findings (e.g. `u` on a `module_versions` drift).
- Color-blind-friendly palette toggle.
- Search (`/`) within the findings pane when a category has many
  entries.
- Real PTY-hosted shell pane (revisit only if the modal pattern
  proves limiting).
