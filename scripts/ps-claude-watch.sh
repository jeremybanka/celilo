#!/usr/bin/env bash
#
# ps-claude-watch.sh — periodic process-count snapshot for the OOM
# investigation tracked in
# infra/docs/CLAUDE_HARNESS_OOM_INVESTIGATION.md.
#
# Designed to run *in the background* BEFORE a fork-bomb hits, so the
# observation survives the moment when no new processes can be forked.
# Each tick spawns a small bounded set of subprocesses (one ps, a few
# awks, one date, one sleep) — does NOT recurse, does NOT live-discover
# children with pgrep -P, cannot amplify with system load. Safe to
# leave running for hours.
#
# Output: one summary line per tick plus up to 3 "representative
# sample" detail lines (top RSS Claude-named processes), all
# timestamped on their own line so grep / sort post-analysis is easy.
#
# What you'll see in normal operation (numbers steady):
#   2026-05-06 15:30:00  total=312  claude=14  Δclaude=+0
#   2026-05-06 15:30:00    rss=523632kB pid=865 claude --permission-mode=auto
#   2026-05-06 15:30:00    rss=495120kB pid=77337 claude --permission-mode=auto
#
# What a leak in progress looks like (Δclaude jumping):
#   2026-05-06 15:30:10  total=358  claude=64   Δclaude=+50
#   2026-05-06 15:30:20  total=470  claude=176  Δclaude=+112
#
# Usage:
#   ./scripts/ps-claude-watch.sh                       # 10s interval, stdout
#   ./scripts/ps-claude-watch.sh 5                     # 5s interval, stdout
#   ./scripts/ps-claude-watch.sh 10 /tmp/claude.log    # 10s, append to file
#
# Background usage (recommended — survives a fork-bomb):
#   nohup ./scripts/ps-claude-watch.sh 10 /tmp/claude-watch.log \
#     >/dev/null 2>&1 &
#   tail -f /tmp/claude-watch.log
#
# To stop a backgrounded watcher:
#   pkill -f ps-claude-watch.sh

set -u

INTERVAL="${1:-10}"
OUTFILE="${2:-/dev/stdout}"

if ! [[ $INTERVAL =~ ^[0-9]+$ ]] || [ "$INTERVAL" -lt 1 ]; then
  echo "Error: interval must be a positive integer, got '$INTERVAL'" >&2
  exit 1
fi

# Header (once).
{
  echo "# ps-claude-watch — interval=${INTERVAL}s ulimit-u=$(ulimit -u) started=$(date '+%Y-%m-%d %H:%M:%S')"
  echo "# columns: <ts>  total=<all-procs>  claude=<claude-named-procs>  Δclaude=<change-since-prev-tick>"
  echo "# detail rows: <ts>    rss=<kB> pid=<pid> <command>"
} >> "$OUTFILE"

prev_claude=0

while true; do
  ts=$(date '+%Y-%m-%d %H:%M:%S')

  # ONE ps invocation per tick. All subsequent processing reads the
  # snapshot variable in shell — no further forks needed.
  snapshot=$(ps -axo pid,ppid,rss,etime,command 2>/dev/null)

  total=$(echo "$snapshot" | awk 'NR > 1 {n++} END {print n+0}')

  # Exclude this script's own PID from the claude count so the watcher
  # doesn't show up as part of the leak it's looking for.
  claude_count=$(echo "$snapshot" \
    | awk -v self="$$" 'NR > 1 && tolower($0) ~ /[c]laude/ && $1 != self {n++} END {print n+0}')

  delta=$((claude_count - prev_claude))
  if [ "$delta" -ge 0 ]; then delta_str="+$delta"; else delta_str="$delta"; fi

  # Top-3 by RSS, as a representative sample of where the memory is.
  top_rss=$(echo "$snapshot" \
    | awk -v self="$$" 'NR > 1 && tolower($0) ~ /[c]laude/ && $1 != self {
        cmd = ""
        for (i = 5; i <= NF; i++) cmd = cmd (i == 5 ? "" : " ") $i
        printf "%d %d %s\n", $3, $1, cmd
      }' \
    | sort -rn \
    | head -3)

  {
    printf '%s  total=%d  claude=%d  Δclaude=%s\n' \
      "$ts" "$total" "$claude_count" "$delta_str"
    if [ -n "$top_rss" ]; then
      echo "$top_rss" | while read -r rss pid cmd; do
        # Truncate command line to keep one line readable.
        printf '%s    rss=%skB pid=%s %s\n' "$ts" "$rss" "$pid" "${cmd:0:120}"
      done
    fi
  } >> "$OUTFILE"

  prev_claude=$claude_count
  sleep "$INTERVAL"
done
