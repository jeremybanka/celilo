#!/usr/bin/env bash
#
# claude-oom-cleanup.sh — aggressive recovery from cele2e-induced
# process exhaustion / claude harness OOM symptoms.
#
# Background:
#
# Claude harness "OOMs" (process swells to 20–43 GB) during cele2e e2e
# test runs turned out to be downstream of fork-starvation, not memory
# exhaustion. The mechanism:
#
#   1. cele2e tests bring up ~15 docker containers + helper processes
#      per test. A clean teardown removes them. A FAILED teardown
#      (timeout, partial-startup, network errors) leaves containers
#      stuck in `Created` / `Exited` state with their containerd-shim
#      and runc helper procs still alive.
#   2. Across enough flaky/timeout tests, the per-user proc count
#      (RLIMIT_NPROC, ulimit -u) climbs. Default on macOS is ~5333.
#   3. When fork() starts returning EAGAIN, claude tries to spawn a
#      Bash subprocess for some tool call, retries fail, the harness
#      allocates buffers/state on the failure path, and we see the
#      RAM swell.
#
# This script kills with extreme prejudice. It does NOT distinguish
# between "live test you care about" and "stuck orphan" — if you have
# a real cele2e test running, don't run this. But after a timeout,
# crash, or any failure shape, run it before doing anything else.
#
# Safe to run multiple times. Idempotent.
#
# Layers, most aggressive last:
#   1. cele2e-wait orphans      → SIGTERM then SIGKILL
#   2. Stale Monitor pipes      → tail -F + while-read consumers
#   3. Cele2e/celilo bun procs  → orphaned test runners
#   4. Docker containers        → `cele2e down --all` then force-rm
#                                 ALL celilo-e2e-* containers
#                                 (regardless of state)
#   5. Docker networks/volumes  → force-remove orphaned celilo-e2e-*
#                                 networks and volumes (these survive
#                                 container removal)
#   6. /tmp scratch             → claude-*-cwd files
#   7. (--nuke only) colima     → full daemon restart, last resort
#                                 when containers are truly stuck
#
# Usage:
#   ~/.claude/scripts/claude-oom-cleanup.sh           # default aggressive
#   ~/.claude/scripts/claude-oom-cleanup.sh --nuke    # also restart colima
#
# After running:
#   - `ps -u $(whoami) | wc -l`  to see your current proc count
#   - `ulimit -u`                to see your fork limit
#   - if procs are still high, increase ulimit or use --nuke

set -uo pipefail

NUKE=false
for a in "$@"; do
  case "$a" in
    --nuke|-n) NUKE=true ;;
    -h|--help)
      sed -n '2,/^$/p' "$0" | sed 's/^# \?//'
      exit 0
      ;;
  esac
done

bold() { printf '\033[1m%s\033[0m\n' "$1"; }
dim()  { printf '\033[2m%s\033[0m\n' "$1"; }
red()  { printf '\033[31m%s\033[0m\n' "$1"; }

bold "=== claude-oom-cleanup ==="
echo "started=$(date '+%Y-%m-%d %H:%M:%S')  procs_before=$(ps -u "$(whoami)" 2>/dev/null | tail -n +2 | wc -l | tr -d ' ')  ulimit=$(ulimit -u 2>/dev/null || echo '?')"
echo

# Helper: dedupe + flatten a multi-line PID list to space-separated.
flatten_pids() {
  echo "$1" | tr '\n' ' ' | tr -s ' ' | xargs -n1 2>/dev/null | sort -u | tr '\n' ' ' | sed 's/ $//'
}

# Helper: SIGTERM a list of PIDs, sleep, then SIGKILL survivors.
sigsweep() {
  local pids
  pids=$(flatten_pids "$1")
  [ -z "$pids" ] && return 0
  # shellcheck disable=SC2086
  kill $pids 2>/dev/null || true
  sleep 1
  # shellcheck disable=SC2086
  kill -9 $pids 2>/dev/null || true
}

# 1. cele2e-wait orphans
bold "[1/7] cele2e-wait orphans"
WAIT_PIDS=$(pgrep -f 'cele2e-wait' 2>/dev/null || true)
if [ -z "$WAIT_PIDS" ]; then
  dim "  (none)"
else
  echo "  Found PIDs: $WAIT_PIDS"
  sigsweep "$WAIT_PIDS"
  echo "  ✓ killed"
fi
echo

# 2. Stale Monitor pipes (tail -F | grep | while read patterns)
bold "[2/7] stale Monitor pipes"
ALL_MONITOR_PIDS=$(flatten_pids "$(
  pgrep -f 'tail -F /tmp/cele2e-' 2>/dev/null
  pgrep -f 'while read line' 2>/dev/null
  pgrep -f 'grep.*--line-buffered.*EXIT' 2>/dev/null
)")
if [ -z "$ALL_MONITOR_PIDS" ]; then
  dim "  (none)"
else
  cnt=$(echo "$ALL_MONITOR_PIDS" | wc -w | tr -d ' ')
  echo "  killing $cnt: $ALL_MONITOR_PIDS"
  sigsweep "$ALL_MONITOR_PIDS"
  echo "  ✓ done"
fi
echo

# 3. Stray cele2e/celilo bun processes (test runners that survived)
bold "[3/7] stray cele2e/celilo bun runners"
ALL_BUN_PIDS=$(flatten_pids "$(
  pgrep -f 'bun.*\.bun/bin/cele2e ' 2>/dev/null
  pgrep -f 'celilo/e2e/src/runner' 2>/dev/null
)")
if [ -z "$ALL_BUN_PIDS" ]; then
  dim "  (none)"
else
  cnt=$(echo "$ALL_BUN_PIDS" | wc -w | tr -d ' ')
  echo "  killing $cnt: $ALL_BUN_PIDS"
  sigsweep "$ALL_BUN_PIDS"
  echo "  ✓ done"
fi
echo

# 4. Cele2e docker stack — try clean shutdown, then nuke leftovers
bold "[4/7] cele2e docker stack"
if command -v cele2e >/dev/null 2>&1; then
  echo "  cele2e down --all..."
  cele2e down --all 2>&1 | sed 's/^/    /' || dim "    (cele2e down failed; continuing)"
fi
# Always force-remove any remaining celilo-e2e-* containers, regardless
# of state (Created, Exited, Restarting, Up). compose down can fail
# leaving behind stuck containers, particularly during partial-startup
# timeouts.
ORPH=$(docker ps -a --format '{{.Names}}' 2>/dev/null | grep -E '^celilo-e2e-' || true)
if [ -n "$ORPH" ]; then
  echo "  Force-removing $(echo "$ORPH" | wc -l | tr -d ' ') stuck containers..."
  echo "$ORPH" | xargs -r docker rm -f 2>&1 | sed 's/^/    /' || true
  echo "  ✓ containers gone"
else
  dim "  (no celilo-e2e-* containers)"
fi
echo

# 5. Docker networks + volumes (survive container removal)
bold "[5/7] cele2e docker networks + volumes"
NETS=$(docker network ls --format '{{.Name}}' 2>/dev/null | grep -E '^celilo-e2e-' || true)
if [ -n "$NETS" ]; then
  echo "  Removing $(echo "$NETS" | wc -l | tr -d ' ') networks..."
  echo "$NETS" | xargs -r -I{} docker network rm {} 2>&1 | sed 's/^/    /' || true
fi
VOLS=$(docker volume ls --format '{{.Name}}' 2>/dev/null | grep -E '^celilo-e2e-' || true)
if [ -n "$VOLS" ]; then
  echo "  Removing $(echo "$VOLS" | wc -l | tr -d ' ') volumes..."
  echo "$VOLS" | xargs -r -I{} docker volume rm {} 2>&1 | sed 's/^/    /' || true
fi
[ -z "$NETS" ] && [ -z "$VOLS" ] && dim "  (none)"
echo

# 6. /tmp scratch
bold "[6/7] /tmp scratch (claude-*-cwd, old cele2e logs)"
removed=0
if compgen -G "/tmp/claude-*-cwd" >/dev/null 2>&1; then
  cnt=$(ls /tmp/claude-*-cwd 2>/dev/null | wc -l | tr -d ' ')
  rm -f /tmp/claude-*-cwd
  removed=$((removed + cnt))
fi
# Old cele2e logs from completed runs (>1 day): drop them too. Don't
# remove fresh ones that an active session might be reading.
if compgen -G "/tmp/cele2e-*.log" >/dev/null 2>&1; then
  cnt=$(find /tmp -maxdepth 1 -name 'cele2e-*.log' -mtime +0 -print 2>/dev/null | wc -l | tr -d ' ')
  find /tmp -maxdepth 1 -name 'cele2e-*.log' -mtime +0 -delete 2>/dev/null || true
  removed=$((removed + cnt))
fi
if [ "$removed" -eq 0 ]; then
  dim "  (none)"
else
  echo "  ✓ removed $removed file(s)"
fi
echo

# 7. Nuclear option: restart colima/docker (only with --nuke)
bold "[7/7] colima restart (--nuke)"
if [ "$NUKE" = "true" ]; then
  if command -v colima >/dev/null 2>&1; then
    echo "  Restarting colima..."
    colima restart 2>&1 | sed 's/^/    /' || red "    colima restart failed"
    echo "  ✓ colima restarted"
  elif command -v docker >/dev/null 2>&1; then
    dim "  colima not on PATH; trying Docker Desktop restart"
    osascript -e 'quit app "Docker"' 2>/dev/null
    sleep 2
    open -a Docker 2>/dev/null
    echo "  ✓ Docker Desktop restart issued (give it 20s to stabilize)"
  else
    red "  no docker daemon control available; manual restart needed"
  fi
else
  dim "  (skipped — pass --nuke if containers are still stuck)"
fi
echo

# Final report
PROCS_AFTER=$(ps -u "$(whoami)" 2>/dev/null | tail -n +2 | wc -l | tr -d ' ')
bold "=== done ==="
echo "procs_after=$PROCS_AFTER  ulimit=$(ulimit -u 2>/dev/null || echo '?')"

REMAINING=$(ps -ef 2>/dev/null | grep -E 'cele2e-wait|celilo-e2e-' | grep -v grep || true)
if [ -z "$REMAINING" ]; then
  echo "  ✓ no cele2e-related processes remaining"
else
  red "  ! still running:"
  echo "$REMAINING" | sed 's/^/    /'
  echo
  dim "  → these survived the sweep. If you didn't intend a live test,"
  dim "  → re-run with --nuke to restart colima."
  exit 1
fi
