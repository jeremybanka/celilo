---
'@celilo/wellspring': minor
---

`ws` with no arguments now opens the watch TUI.

It is what gets run many times a day and typing `watch` every time was pure
friction. `ws watch` still works and means the same thing, and `ws report` is
the new way to ask for the static report at a terminal.

Safe for scripts and agents by construction: Ink cannot open against a pipe, so
a run with no TTY prints the report instead — and `--json`, `--quick` and
`--menubar` are exempt from the TUI outright, which is what keeps the SwiftBar
plugin's once-a-minute `ws --menubar --quick` working.
