#!/usr/bin/env bash
#
# celilo-deploy.sh — detached-fire wrapper for LIVE-fleet celilo operations
# (`module deploy`, `module update`, `system update`). The deploy analog of
# scripts/cele2e-run.sh, and the executable half of the /celilo-deploy skill.
#
# Why this exists
# ---------------
# Driving a long celilo deploy from Claude kept going wrong in the same ways:
#   - self-matching watcher shells: `pgrep -f "celilo.*deploy"` matches the
#     watcher's OWN command line, so it never sees zero matches and never
#     exits — a zombie shell the harness tracks forever.
#   - redundant watchers layered on a `run_in_background` command that already
#     signals its own completion.
#   - no surfaced RUNID / LOG / `tail -f` contract, so the operator had zero
#     view of a detached run.
#
# This wrapper fixes all three by giving Claude exactly what cele2e-run.sh
# gives it: fire the operation detached (`nohup … & disown`), have the
# spawned shell append a definitive `=== EXIT <rc>` marker to a known log
# when it's done, and print a stable key=value contract for the caller to
# parse. Claude then watches with ONE one-shot grep on the marker TEXT IN THE
# LOG FILE — which can't appear in the watcher's own command line, so it
# can't self-match:
#
#     until grep -q "=== EXIT" <LOG> 2>/dev/null; do sleep 1; done
#
# run via `Bash run_in_background`. The loop exits cleanly when the marker
# lands; the harness sends a single completion notification. No TaskStop, no
# pgrep, no leaked watcher.
#
# Interview questions (the reactive responder loop)
# -------------------------------------------------
# A deploy that needs config/secret/ensure input emits `config.required.*` /
# `secret.required.*` / `ensure.required.*` on the bus and (today) waits
# forever for a reply (busInterview timeoutMs:0). The skill detects the
# pending query with `celilo events tail --type 'config.required.*'`, asks
# the operator, and answers with `celilo events reply <id> <value-json>`.
# No responder process is needed for that flow.
#
# `--responder` launches a background probe-answerer
# (`celilo events respond --values <empty-map>`) alongside the deploy. It
# answers `responder.probe` so any code path that probes-and-bails when no
# responder is listening (the standalone `module generate` command today, and
# the deploy path once celilo#94 (interview probes and bails with no responder) is fixed) proceeds instead of bailing — while
# still leaving the real questions pending for `events reply`. Off by default
# because the current deploy path doesn't probe.
#
# Usage
# -----
#   scripts/celilo-deploy.sh [--responder] <celilo-subcommand...>
#     scripts/celilo-deploy.sh module deploy technitium
#     scripts/celilo-deploy.sh module update ../modules/technitium
#     scripts/celilo-deploy.sh system update --module technitium
#     scripts/celilo-deploy.sh --responder module deploy caddy
#
# Override the celilo binary with CELILO_BIN (default: <infra>/celilo).
#
# Reading the result, after the log contains "=== EXIT":
#   - exit code:   cat /tmp/celilo-deploy-<runid>.exit
#   - structured:  celilo events tail --limit 10 \
#                    | sed 's/\x1b\[[0-9;]*m//g' \
#                    | grep -A 8 "deploy.completed.<module>"

set -u

WANT_RESPONDER=0
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --responder|--with-responder)
      WANT_RESPONDER=1
      ;;
    *)
      ARGS+=("$arg")
      ;;
  esac
done

if [ "${#ARGS[@]}" -lt 1 ]; then
  echo "Usage: $0 [--responder] <celilo-subcommand...>" >&2
  echo "  e.g. $0 module deploy technitium" >&2
  echo "       $0 module update ../modules/technitium" >&2
  echo "       $0 system update --module technitium" >&2
  exit 2
fi

INFRA_DIR="${CELILO_INFRA_DIR:-$HOME/hobby/infra}"
CELILO_BIN="${CELILO_BIN:-$INFRA_DIR/celilo}"

if [ ! -x "$CELILO_BIN" ]; then
  echo "ERROR: celilo binary not found/executable at $CELILO_BIN" >&2
  echo "  Override with CELILO_BIN=<path> $0 ..." >&2
  exit 3
fi

RUNID=$(uuidgen | tr 'A-Z' 'a-z')
LOG="/tmp/celilo-deploy-$RUNID.log"
EXIT_FILE="/tmp/celilo-deploy-$RUNID.exit"
echo "$RUNID" > /tmp/celilo-deploy-current-runid.txt

# Best-effort RESULT_EVENT_TYPE: a `module deploy <id>` emits
# deploy.completed.<id> / deploy.failed.<id>. Other shapes touch one or more
# modules, so we fall back to the glob and let the caller read the tail.
RESULT_EVENT_TYPE="deploy.completed.*"
if [ "${ARGS[0]}" = "module" ] && [ "${ARGS[1]:-}" = "deploy" ] && [ -n "${ARGS[2]:-}" ]; then
  case "${ARGS[2]}" in
    -*) : ;;  # a flag, not a module id
    *) RESULT_EVENT_TYPE="deploy.completed.${ARGS[2]}" ;;
  esac
fi

# Optional probe-answerer. Empty values map → answers `responder.probe`,
# skips (does NOT answer) real config/secret/ensure questions, leaving them
# pending for `events reply`. Generous idle/max so it outlives the deploy's
# slow phases; the deploy's post-run step kills it regardless.
RESPONDER_PID=""
RESPONDER_LOG=""
if [ "$WANT_RESPONDER" = "1" ]; then
  RMAP="/tmp/celilo-deploy-$RUNID.responder.json"
  RESPONDER_LOG="/tmp/celilo-deploy-$RUNID.responder.log"
  printf '{"config":{},"secrets":{},"ensures":{}}' > "$RMAP"
  nohup "$CELILO_BIN" events respond --values "$RMAP" \
      --idle-timeout 30m --max-duration 60m --emittedBy claude-deploy-probe \
      >"$RESPONDER_LOG" 2>&1 </dev/null & disown
  RESPONDER_PID=$!
fi

# macOS notification dispatch — resolve the binary here where PATH is the
# operator's, call it foreground (briefly) inside the spawned shell.
NOTIFIER_BIN=""
if command -v terminal-notifier >/dev/null 2>&1; then
  NOTIFIER_BIN=$(command -v terminal-notifier)
fi
RUNID_SHORT="${RUNID:0:8}"
LABEL="${ARGS[*]}"

# Fire detached. The spawned bash:
#   1. runs the celilo operation, capturing all output to $LOG
#   2. records the exit code to $EXIT_FILE
#   3. kills the probe-answerer (if any)
#   4. appends the canonical `=== EXIT <rc>` marker — the one-shot watcher's
#      break condition AND the "operation done, read the result" signal
#   5. fires a desktop notification
cd "$INFRA_DIR" && \
  nohup bash -c "
    '$CELILO_BIN' ${ARGS[*]} > '$LOG' 2>&1
    rc=\$?
    echo \"\$rc\" > '$EXIT_FILE'
    if [ -n '$RESPONDER_PID' ]; then kill '$RESPONDER_PID' 2>/dev/null; fi
    echo \"=== EXIT \$rc ===\" >> '$LOG'
    if [ \"\$rc\" = '0' ]; then status='succeeded'; else status=\"failed (exit \$rc)\"; fi
    if [ -n '$NOTIFIER_BIN' ]; then
      '$NOTIFIER_BIN' -title 'celilo: $LABEL' -message \"\$status — runid $RUNID_SHORT\" -sound Glass >/dev/null 2>&1
    else
      osascript -e \"display notification \\\"\$status — runid $RUNID_SHORT\\\" with title \\\"celilo: $LABEL\\\" sound name \\\"Glass\\\"\" >/dev/null 2>&1
    fi
  " </dev/null >/dev/null 2>&1 & disown

# Confirm the spawn actually happened (log file is the direct evidence the
# redirect ran). We check the file, not a process name — the spawned shell is
# `bash -c celilo … > $LOG`, which pgrep can't reliably match through quoting
# (and matching it would be the self-match trap this wrapper exists to avoid).
sleep 1
if [ ! -f "$LOG" ]; then
  echo "ERROR: log file not created — celilo likely failed to spawn" >&2
  echo "  Expected: $LOG" >&2
  exit 4
fi

# Stable key=value contract for the caller to parse.
echo "RUNID=$RUNID"
echo "OPERATION=$LABEL"
echo "LOG=$LOG"
echo "EXIT_FILE=$EXIT_FILE"
echo "WAIT_FOR_MARKER==== EXIT"
echo "RESULT_EVENT_TYPE=$RESULT_EVENT_TYPE"
if [ "$WANT_RESPONDER" = "1" ]; then
  echo "RESPONDER_PID=$RESPONDER_PID"
  echo "RESPONDER_LOG=$RESPONDER_LOG"
fi
# Surface this on the FIRST response line after firing — the run is detached;
# without it the operator has no view of progress.
echo
echo "▶ TAIL WITH:  tail -f $LOG"
