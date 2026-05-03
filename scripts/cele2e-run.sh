#!/usr/bin/env bash
#
# cele2e-run.sh — the ONLY safe way for Claude to run a cele2e e2e test.
#
# Why this script exists (read the gory details before touching it):
#
# Three out of three other invocation shapes OOM the Claude harness
# (process swells to 20–43 GB) at *bash-task completion*, regardless
# of test outcome:
#
#   - `Bash` tool foreground:   `cele2e run <name>` → claude waits for
#                                completion → harness OOMs at reap.
#   - `Bash` tool background:   same with `run_in_background: true`
#                                → harness OOMs when notified of done.
#   - `Agent` subagent:          dispatch cele2e-runner subagent →
#                                harness OOMs in the subagent's
#                                completion-event handling.
#
# We don't have a clean repro for the harness bug, but we DO have a
# pattern that doesn't trigger it: kick the test off as a fully
# detached process with `nohup … & disown`, then have Claude poll a
# small log file via the Monitor tool until a sentinel marker appears.
# Each Claude → bash round-trip is sub-second; the harness never has
# a long-running task to reap.
#
# Bonus problems this works around:
#   - `cele2e-wait`'s orphan-watchdog fires on intentional detach,
#     killing the wait wrapper before it can emit its JSON. We dodge
#     by skipping cele2e-wait entirely; we read the bus directly.
#   - Lunacycle's local node_modules/.bin shadows the global cele2e
#     binary. We force PATH=$HOME/.bun/bin:$PATH so the published
#     cele2e wins.
#   - macOS has no `setsid`. nohup + disown is sufficient on Darwin.
#
# Usage:
#   ~/.claude/scripts/cele2e-run.sh <test-name>
#
# Output: a few lines of key=value, suitable for `eval` or for Claude
# to parse into a Monitor invocation.
#
# Reading the result, after the log file contains "Full logs:":
#   - exit code:    cat /tmp/cele2e-$RUNID.exit
#   - structured:   celilo events tail --limit 5 | grep -A 8 \
#                     "e2e.run.completed.$RUNID"
#
# Cleanup script if anything goes wrong (orphan accumulation):
#   ~/.claude/scripts/claude-oom-cleanup.sh

set -u

if [ $# -lt 1 ]; then
  echo "Usage: $0 <test-name>" >&2
  echo "  e.g. $0 iptables-deploy" >&2
  exit 2
fi

TEST_NAME="$1"
shift
# Remaining args (--keep, --reuse, --published, etc.) get forwarded
# to cele2e run unmodified. Simple flags only; if you need quoted
# values containing spaces, invoke the underlying pattern directly.
EXTRA_ARGS="$*"
RUNID=$(uuidgen | tr 'A-Z' 'a-z')
LOG="/tmp/cele2e-$RUNID.log"
EXIT_FILE="/tmp/cele2e-$RUNID.exit"
INFRA_DIR="${CELILO_INFRA_DIR:-$HOME/hobby/infra}"

# Working directory — cele2e's discovery starts here. Two cases:
#
#   1. Default ($CELE2E_FROM unset): use $INFRA_DIR. Tests live at
#      $INFRA_DIR/e2e/tests/ or in $INFRA_DIR/modules/<m>/e2e/tests/.
#      Cele2e's CLI dispatcher walks both. Set E2E_TEST_DIR so the
#      top-level e2e/tests/ resolves correctly (cele2e's default
#      `<cwd>/tests` doesn't match our layout — see runner.ts).
#
#   2. Per-module ($CELE2E_FROM=/path/to/module): cd into that
#      module's directory. cele2e auto-detects via the presence of
#      manifest.yml and runs the module's e2e/tests/ directly. We
#      DON'T set E2E_TEST_DIR in this case — cele2e's module-mode
#      resolution (resolveModuleTestsDir) finds <module>/e2e on
#      its own.
#
# Examples:
#   ~/.claude/scripts/cele2e-run.sh smoke
#       → infra/e2e/tests/smoke.test.ts
#   ~/.claude/scripts/cele2e-run.sh caddy-direct-internet
#       → infra/modules/caddy/e2e/tests/caddy-direct-internet.test.ts
#       (auto-discovered via cele2e's module-walk)
#   CELE2E_FROM=~/hobby/lunacycle ~/.claude/scripts/cele2e-run.sh deploy
#       → ~/hobby/lunacycle/e2e/tests/deploy.test.ts
WORK_DIR="${CELE2E_FROM:-$INFRA_DIR}"

# Persist the runid for the next invocation to read (matches the
# convention claude-oom-cleanup.sh and Monitor scripts use).
echo "$RUNID" > /tmp/celilo-current-runid.txt

if [ ! -d "$INFRA_DIR" ]; then
  echo "ERROR: infra dir not found at $INFRA_DIR" >&2
  echo "  Override with CELILO_INFRA_DIR=<path> $0 $TEST_NAME" >&2
  exit 3
fi
if [ ! -d "$WORK_DIR" ]; then
  echo "ERROR: work dir not found at $WORK_DIR" >&2
  echo "  Set CELE2E_FROM=<path> to point at a celilo module or infra root" >&2
  exit 3
fi

# Pre-flight cleanup: every test run starts clean. The cleanup script
# is idempotent and safe to run when nothing's stuck. The cost (~1-2s)
# is negligible vs the cost of a leaked-orphan-induced fork-storm
# OOM. This handles the common case of "previous test timed out and
# left containers behind" without requiring the operator to remember.
# Skippable via CELE2E_SKIP_CLEANUP=1 if you really need to chain
# back-to-back tests without intermediate cleanup (e.g. --keep flow).
if [ "${CELE2E_SKIP_CLEANUP:-0}" != "1" ]; then
  CLEANUP="$INFRA_DIR/scripts/oom-cleanup.sh"
  [ ! -x "$CLEANUP" ] && CLEANUP="$HOME/.claude/scripts/claude-oom-cleanup.sh"
  if [ -x "$CLEANUP" ]; then
    "$CLEANUP" >&2 2>&1 | sed 's/^/[cleanup] /' >&2 || true
    echo >&2
  else
    echo "WARNING: cleanup script not found, skipping pre-flight" >&2
  fi
fi

# nohup + disown detaches from the calling shell; PATH override ensures
# the global cele2e binary wins over any local node_modules/.bin.
# bash -c wrapper captures cele2e's exit code into $EXIT_FILE so the
# poller can distinguish pass/fail without re-reading the full log.
# --no-interactive here is CELE2E's flag, not celilo's (which was
# removed in stage 4). Cele2e's flag suppresses its TTY animations
# (braille spinners) and emits `[progress:*]` markers instead. Always
# pass it because the wrapper always detaches → always non-TTY →
# spinner frames are pure noise in the log file. Cele2e SHOULD detect
# non-TTY automatically (stdout is a file), but the auto-detect leaks
# spinner frames anyway as of @celilo/e2e@0.7.6 — this flag is the
# reliable workaround. The flag is NOT forwarded to celilo subcommands.
#
# E2E_TEST_DIR override: cele2e's CLI dispatcher (cli/index.ts) calls
# `detectTestDir()` which reads E2E_TEST_DIR first thing — when set,
# it returns `{ stateDir: $E2E_TEST_DIR, testsPath: $E2E_TEST_DIR/tests }`
# directly. Without it, the dispatcher falls back to `<cwd>/tests`,
# which lands at `infra/tests/` (doesn't exist) when invoked from
# infra/. Top-level tests live at `infra/e2e/tests/`, so we set
# E2E_TEST_DIR=$INFRA_DIR/e2e to get the right lookup.
#
# Important: setting E2E_TESTS_PATH directly DOESN'T work because the
# dispatcher overrides it with its own detectedTestsPath value before
# invoking the inner runner. E2E_TEST_DIR is the actual hook.
#
# This doesn't affect module-test discovery — when a positional matches
# a module's test (e.g. caddy-direct-internet), the dispatcher sets
# E2E_MODULE_DIR and the runner ignores E2E_TESTS_PATH.
#
# Sentinel: the bash wrapper appends `=== EXIT <rc> ===` to the log
# after cele2e returns, so a fast-fail (cele2e bails before writing
# its own `Full logs:` line) still produces a definitive marker the
# Monitor can break on. Without this, fast-fails hang the poller
# until its 10min timeout. The marker is the canonical "test is
# done, read the result" signal.
# If WORK_DIR is a module (manifest.yml present), let cele2e's module-
# mode auto-detection do its job — DON'T set E2E_TEST_DIR (that would
# misroute the lookup). For the infra-root case, the override is what
# makes infra/e2e/tests/ findable.
if [ -f "$WORK_DIR/manifest.yml" ]; then
  E2E_TEST_DIR_ARG=""
else
  E2E_TEST_DIR_ARG="E2E_TEST_DIR=$INFRA_DIR/e2e"
fi

cd "$WORK_DIR" && \
  env CELE2E_RUN_ID="$RUNID" \
      PATH="$HOME/.bun/bin:$PATH" \
      $E2E_TEST_DIR_ARG \
  nohup bash -c "cele2e run '$TEST_NAME' --no-interactive $EXTRA_ARGS > '$LOG' 2>&1; rc=\$?; echo \"\$rc\" > '$EXIT_FILE'; echo \"=== EXIT \$rc ===\" >> '$LOG'" \
  </dev/null >/dev/null 2>&1 & disown

# Tiny sleep to let the spawn settle so we can confirm it actually
# started (vs a fork failure that'd otherwise be silent). We check
# for the log file, not for a process name — the spawned process is
# `bash -c cele2e run '<name>' > $LOG 2>&1`, which `pgrep -f` can't
# reliably match through the shell quoting. The log file is the most
# direct evidence the redirect happened, which means the bash spawn
# itself succeeded.
sleep 1

if [ ! -f "$LOG" ]; then
  echo "ERROR: log file not created — cele2e likely failed to spawn" >&2
  echo "  Expected: $LOG" >&2
  exit 4
fi

# Output for the caller to parse. Stable key=value lines.
echo "RUNID=$RUNID"
echo "TEST=$TEST_NAME"
echo "WORK_DIR=$WORK_DIR"
echo "LOG=$LOG"
echo "EXIT_FILE=$EXIT_FILE"
echo "WAIT_FOR_MARKER==== EXIT"
echo "RESULT_EVENT_TYPE=e2e.run.completed.$RUNID"
# Human-readable tail prompt — Claude MUST surface this line to the
# operator on the very first response after firing. Without it, the
# operator has no view of the running test (it's detached). The
# arrow + bold-ish prefix is intentional: hard to miss in a transcript.
echo
echo "▶ TAIL WITH:  tail -f $LOG"
