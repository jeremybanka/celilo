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
# pattern that reduces its frequency: kick the test off as a fully
# detached process with `nohup … & disown`, then have Claude poll a
# small log file via a one-shot `Bash` task with `run_in_background:
# true` running an `until grep -q "=== EXIT" $LOG; do sleep 1; done`
# loop. The loop exits cleanly when the marker arrives — no
# `TaskStop` needed, no long-running watcher process to leak.
#
# We previously used the `Monitor` tool (continuous `tail -f | grep`)
# for this, but `tail -f` never exits on its own and the harness
# tracks it as a live task until `TaskStop`. Whether `TaskStop`
# actually reaps the underlying process tree is unverified — see
# `infra/docs/CLAUDE_HARNESS_OOM_INVESTIGATION.md` for the open
# investigation. The `until-grep + run_in_background` shape avoids
# the question entirely.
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
# to parse into a `Bash run_in_background` invocation.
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
  echo "Usage: $0 [--build] <test-name|--all> [test-flags...]" >&2
  echo "  e.g. $0 iptables-deploy" >&2
  echo "       $0 --build install-sh    # rebuild infra first, then run" >&2
  echo "       $0 --all                 # full regression (every module suite + top-level)" >&2
  exit 2
fi

# Parse our own flags out before anything else; everything we don't
# recognize is forwarded as cele2e's own --keep / --reuse / etc.
WANT_BUILD=0
TEST_NAME=""
EXTRA_ARGS=""
WANT_KEEP=0
SUITE_MODE=0
for arg in "$@"; do
  case "$arg" in
    --build|--with-build)
      WANT_BUILD=1
      ;;
    --all)
      # Full-regression suite mode: fire `cele2e run --all` (every module
      # suite + the top-level e2e/tests/) instead of a single named test.
      # Same detached RUNID/LOG/EXIT contract (ISS-0013).
      SUITE_MODE=1
      ;;
    --keep)
      # Forward --keep to cele2e AND skip the wrapper's post-run
      # cleanup. Without this branch, the cleanup would `cele2e down
      # --all` between the test ending and the EXIT marker write,
      # tearing down the network the operator wanted preserved for
      # diagnostics.
      WANT_KEEP=1
      EXTRA_ARGS="$EXTRA_ARGS $arg"
      ;;
    *)
      if [ -z "$TEST_NAME" ] && [ "${arg:0:1}" != "-" ]; then
        TEST_NAME="$arg"
      else
        EXTRA_ARGS="$EXTRA_ARGS $arg"
      fi
      ;;
  esac
done

# A bare literal `all` test-name is an alias for --all (so both
# `cele2e-run.sh all` and `cele2e-run.sh --all` enter suite mode).
if [ "$TEST_NAME" = "all" ]; then
  SUITE_MODE=1
  TEST_NAME=""
fi

if [ "$SUITE_MODE" = "1" ] && [ "$WANT_KEEP" = "1" ]; then
  echo "ERROR: --keep is single-test only; it can't be combined with --all." >&2
  echo "  Run one named test with --keep, or drop --keep for the full suite." >&2
  exit 2
fi

if [ "$SUITE_MODE" != "1" ] && [ -z "$TEST_NAME" ]; then
  echo "Usage: $0 [--build] <test-name|--all> [test-flags...]" >&2
  echo "  e.g. $0 --build install-sh" >&2
  echo "       $0 --all              # full regression (every test)" >&2
  exit 2
fi

# Human-readable label for logs, notifications, and the EXIT marker.
if [ "$SUITE_MODE" = "1" ]; then
  TEST_LABEL="all"
else
  TEST_LABEL="$TEST_NAME"
fi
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

# Optional build-infra step. When --build is passed, run the workspace
# `./cele2e build-infra` foreground and capture every line to a fixed
# log path so post-mortem (Claude side: `cat /tmp/cele2e-build-infra.log`)
# never requires the operator to copy-paste their scrollback. Build-infra
# itself is fast-moving (image builds + bake step), so foreground is
# fine — the operator wants to see it tick. Only the test fire detaches.
#
# On build-infra failure: write the exit marker, surface the log path,
# bail without firing the test. The operator can say "test done" or
# "build done" and Claude reads the log directly.
BUILD_LOG="/tmp/cele2e-build-infra.log"
BUILD_EXIT_FILE="/tmp/cele2e-build-infra.exit"
if [ "$WANT_BUILD" = "1" ]; then
  CELE2E_WRAPPER="$INFRA_DIR/cele2e"
  if [ ! -x "$CELE2E_WRAPPER" ]; then
    echo "ERROR: workspace cele2e wrapper not found at $CELE2E_WRAPPER" >&2
    echo "  --build requires the workspace dispatcher; install at infra root or drop the flag" >&2
    exit 5
  fi
  echo "▶ build-infra (foreground; output also at $BUILD_LOG)" >&2
  echo >&2
  set +e
  "$CELE2E_WRAPPER" build-infra 2>&1 | tee "$BUILD_LOG"
  rc=${PIPESTATUS[0]}
  set -e
  echo "$rc" > "$BUILD_EXIT_FILE"
  echo "=== BUILD-INFRA EXIT $rc ===" >> "$BUILD_LOG"
  if [ "$rc" -ne 0 ]; then
    echo >&2
    echo "ERROR: build-infra failed (exit $rc). Log at $BUILD_LOG" >&2
    echo "  Test fire skipped. Re-run after fixing the build." >&2
    exit "$rc"
  fi
  echo >&2
  echo "▶ build-infra ok; firing test detached…" >&2
  echo >&2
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
# after cele2e returns AND post-run cleanup completes, so a fast-fail
# (cele2e bails before writing its own `Full logs:` line) still produces
# a definitive marker the Monitor can break on. Without this, fast-fails
# hang the poller until its 10min timeout. The marker is the canonical
# "test is done, docker is stopped, read the result" signal.
#
# Post-run cleanup (the `oom-cleanup.sh` invocation between cele2e exit
# and the EXIT marker) is what makes Claude's post-test handling safe:
# even if cele2e crashed mid-startup with containers half-up, dockerd
# is quiesced before the operator's harness sees the event. Closes the
# OOM exposure window from "however long Claude takes to react" to
# "wrapper-bounded ~2-5s." Don't remove this — the entire safety
# argument for this wrapper rests on docker being down at EXIT time.
#
# If WORK_DIR is a module (manifest.yml present), let cele2e's module-
# mode auto-detection do its job — DON'T set E2E_TEST_DIR (that would
# misroute the lookup). For the infra-root case, the override is what
# makes infra/e2e/tests/ findable.
if [ "$SUITE_MODE" = "1" ] || [ -f "$WORK_DIR/manifest.yml" ]; then
  # Suite mode: the workspace `./cele2e run --all` resolves the repo root and
  # sets E2E_TEST_DIR itself, so don't override it here.
  E2E_TEST_DIR_ARG=""
else
  E2E_TEST_DIR_ARG="E2E_TEST_DIR=$INFRA_DIR/e2e"
fi

# Build the cele2e invocation. Suite mode uses the WORKSPACE wrapper
# (`$INFRA_DIR/cele2e`) because `run --all` may not exist in the globally
# installed/published cele2e on PATH; single-test mode uses whatever cele2e
# PATH resolves (the wrapper forces $HOME/.bun/bin to win).
if [ "$SUITE_MODE" = "1" ]; then
  CELE2E_INVOKE="'$INFRA_DIR/cele2e' run --all --no-interactive$EXTRA_ARGS"
else
  CELE2E_INVOKE="cele2e run '$TEST_NAME' --no-interactive$EXTRA_ARGS"
fi

# Resolve the cleanup script path the same way pre-flight does, so the
# post-run cleanup uses whichever variant is locally installed.
POST_CLEANUP="$INFRA_DIR/scripts/oom-cleanup.sh"
[ ! -x "$POST_CLEANUP" ] && POST_CLEANUP="$HOME/.claude/scripts/claude-oom-cleanup.sh"

# Notification dispatch: resolve `terminal-notifier` to an ABSOLUTE
# path here in the wrapper (where PATH is reliable from the operator's
# shell), then call it without backgrounding inside bash -c. Earlier
# version backgrounded the notifier with `&` inside the bash -c chain
# — when bash -c exited, the orphaned notifier process sometimes lost
# its NSUserNotificationCenter context and the banner never displayed.
# Calling it foreground (briefly — ~50ms) is harmless and reliable.
# Falls back to osascript if terminal-notifier isn't installed.
NOTIFIER_BIN=""
if command -v terminal-notifier >/dev/null 2>&1; then
  NOTIFIER_BIN=$(command -v terminal-notifier)
fi
RUNID_SHORT="${RUNID:0:8}"

cd "$WORK_DIR" && \
  env CELE2E_RUN_ID="$RUNID" \
      PATH="$HOME/.bun/bin:$PATH" \
      $E2E_TEST_DIR_ARG \
  nohup bash -c "$CELE2E_INVOKE > '$LOG' 2>&1; rc=\$?; echo \"\$rc\" > '$EXIT_FILE'; if [ \"$WANT_KEEP\" != \"1\" ]; then '$POST_CLEANUP' >>'$LOG' 2>&1 || true; fi; echo \"=== EXIT \$rc ===\" >> '$LOG'; if [ \"\$rc\" = \"0\" ]; then status='passed'; verb='passed'; else status=\"failed (exit \$rc)\"; verb='failed'; fi; if [ -n '$NOTIFIER_BIN' ]; then '$NOTIFIER_BIN' -title \"cele2e: $TEST_LABEL\" -message \"\$status — runid $RUNID_SHORT\" -sound Glass >/dev/null 2>&1; else osascript -e \"display notification \\\"\$status — runid $RUNID_SHORT\\\" with title \\\"cele2e: $TEST_LABEL\\\" sound name \\\"Glass\\\"\" >/dev/null 2>&1; fi; say \"cele2e $TEST_LABEL \$verb\" >/dev/null 2>&1 &" \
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
echo "TEST=$TEST_LABEL"
echo "WORK_DIR=$WORK_DIR"
echo "LOG=$LOG"
echo "EXIT_FILE=$EXIT_FILE"
echo "WAIT_FOR_MARKER==== EXIT"
echo "RESULT_EVENT_TYPE=e2e.run.completed.$RUNID"
if [ "$WANT_BUILD" = "1" ]; then
  echo "BUILD_LOG=$BUILD_LOG"
fi
# Human-readable tail prompt — Claude MUST surface this line to the
# operator on the very first response after firing. Without it, the
# operator has no view of the running test (it's detached). The
# arrow + bold-ish prefix is intentional: hard to miss in a transcript.
echo
echo "▶ TAIL WITH:  tail -f $LOG"
