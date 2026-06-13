# Running cele2e e2e tests

## TL;DR

```sh
~/.claude/scripts/claude-oom-cleanup.sh   # idempotent recovery
infra/scripts/cele2e-run.sh <test-name>   # fire ONE test detached, prints RUNID + LOG
infra/scripts/cele2e-run.sh --all         # fire the FULL regression (every test) detached
tail -f /tmp/cele2e-<runid>.log           # watch progress in another terminal
celilo events tail --limit 5 | grep -A 8 "e2e.run.completed.<runid>"   # structured result
```

## Running the full regression (all tests)

After a cross-cutting change, run **every** Docker e2e test — both the module
suites (`modules/*/e2e/*.test.ts`) and the top-level ones (`e2e/tests/*.test.ts`)
— with one command:

```sh
cele2e list               # see exactly what --all will run (grouped, with counts)
cele2e run --all          # foreground, from the infra repo root
infra/scripts/cele2e-run.sh --all   # same, but detached (the Claude-safe path)
```

`cele2e run --all` resolves the repo root itself (via `E2E_INVOKE_CWD`), so it
works through the `./cele2e` wrapper's internal `cd` and is immune to which
directory you invoke it from. `--all-modules` runs just the module suites (no
top-level tests). The detached wrapper's `--all` mode uses the **workspace**
`./cele2e` (not the globally-installed one) because `run --all` may not exist in
an older published `cele2e`. A literal `cele2e-run.sh all` is accepted as an
alias for `--all`.

## Why this script exists

The Claude Code harness has a memory bug where the harness process swells to 20–43 GB at the moment a `Bash` task containing `cele2e` completes. We confirmed it reproducibly across three different shapes:

- `Bash` foreground call to `cele2e run …` → harness OOMs at task reap.
- `Bash` with `run_in_background: true` waiting on a `cele2e` command → harness OOMs when notified of done.
- `Agent` dispatch to a `cele2e-runner` subagent → harness OOMs during subagent completion handling.

In every case memory was flat *throughout the test run* and only cliffed *at completion*, regardless of whether the test passed or failed. The cause appears to live in the harness's task-completion handler, upstream of our code; we don't have a fix.

`scripts/cele2e-run.sh` works around the bug by **fully detaching cele2e from the Claude harness**:

```sh
nohup bash -c "cele2e run '$TEST_NAME' > '$LOG' 2>&1; echo \$? > '$EXIT_FILE'" \
  </dev/null >/dev/null 2>&1 & disown
```

The Bash tool returns sub-second with just the RUNID/LOG/marker info. Claude (or a human script) polls a small log file for the `Full logs:` sentinel that cele2e emits at completion, then reads the structured result from the bus event payload (`e2e.run.completed.<runId>`). The harness never has a long-running task to reap.

The script also handles two adjacent annoyances:

- **Lunacycle's local `node_modules/.bin` shadows the global `cele2e` binary.** The wrapper forces `PATH=$HOME/.bun/bin:$PATH` so the published `cele2e` wins.
- **macOS has no `setsid`.** `nohup … & disown` is sufficient on Darwin.

## What about `cele2e-wait`?

`cele2e-wait` (in `@celilo/e2e`) is a useful wrapper for non-Claude callers: CI scripts, ad-hoc tooling, anything that wants `cele2e run` plus a structured JSON exit summary. It also has an orphan-watchdog that prevents `cele2e-wait` orphans from polling forever after a parent crash.

For the **Claude path** we skip it. The watchdog mistakes intentional detach for a parent crash and self-exits before emitting its JSON, so we can't rely on its return value. Plus running `cele2e` directly avoids one process layer.

## How to use the wrapper

### 1. Cleanup first

Always run the recovery script before a test, in case a previous Claude session crashed and left orphans:

```sh
~/.claude/scripts/claude-oom-cleanup.sh
```

This is idempotent — it kills any leftover `cele2e-wait` processes, runs `cele2e down --all` to remove the shared docker network, and clears `/tmp/claude-*-cwd` scratch.

### 2. Fire the test detached

```sh
infra/scripts/cele2e-run.sh <test-name> [extra-args]
```

`extra-args` get forwarded to `cele2e run` unchanged — `--keep`, `--reuse`, `--published`, etc.

The wrapper prints stable `KEY=value` lines for the caller to parse:

```
RUNID=df46bf1b-…
TEST=iptables-deploy
LOG=/tmp/cele2e-df46bf1b-….log
EXIT_FILE=/tmp/cele2e-df46bf1b-….exit
WAIT_FOR_MARKER=Full logs:
RESULT_EVENT_TYPE=e2e.run.completed.df46bf1b-…
```

The runid is also written to `/tmp/celilo-current-runid.txt` for ergonomics.

### 3. Watch progress

In another terminal:

```sh
tail -f /tmp/cele2e-<runid>.log
```

Or if you're driving from Claude, use the `Monitor` tool with a poll loop that greps the log for `Full logs:` and exits when found:

```sh
LOG=/tmp/cele2e-<runid>.log
while true; do
  [ -f "$LOG" ] && grep -q "Full logs:" "$LOG" && { echo DONE; break; }
  echo "polling..."  # one event line per Monitor tick
  sleep 20
done
```

### 4. Read the result

```sh
# Exit code from cele2e itself:
cat /tmp/cele2e-<runid>.exit

# Structured result from the bus:
celilo events tail --limit 5 | grep -A 8 "e2e.run.completed.<runid>"
```

The bus payload has `total`, `passed`, `failed`, `durationMs`, and `resultsDir` (where the rich logs live).

### 5. Failure diagnosis

```sh
tail -30 /tmp/cele2e-<runid>.log | sed 's/\x1b\[[0-9;]*m//g'
```

The last line of the log is `Full logs: /Users/.../infra/results/<timestamp>/`. The `output.log` in there has the full test transcript, but **never `cat` it whole** — it can be megabytes of ANSI. `head`, `tail`, and `grep -E "fail|Error|Traceback"` are the safe shapes.

## Hard rules

- **Always use the wrapper.** Don't run `cele2e run`, `cele2e-wait`, or `cele2e` directly via Claude's `Bash` tool — they OOM the harness at completion.
- **Don't use the `cele2e-runner` Claude subagent.** It exists at `~/.claude/agents/cele2e-runner.md.disabled-2026-05-02` (renamed so it's not auto-discovered) — same OOM bug.
- **Never `cat` a result log.** `tail -30` or `grep | tail -10` is the safe shape.
- **Never run two cele2e tests concurrently.** The start-of-run cleanup in `@celilo/e2e` force-removes every `celilo-e2e-*` container regardless of `--keep` state.
- **If Claude OOMs anyway**, kill the harness, run `~/.claude/scripts/claude-oom-cleanup.sh`, restart Claude.

## Diagnostics

For deep debugging, run with `--keep` so the network stays up after the test:

```sh
infra/scripts/cele2e-run.sh caddy-direct-internet --keep
```

Then probe the kept network:

```sh
docker ps --format '{{.Names}}' | grep celilo-e2e-
docker exec <project>-management-1 ...
```

Running ANY other cele2e command afterwards will wipe the kept network, so finish your debugging before moving on.

## Implementation notes

- The wrapper lives at `infra/scripts/cele2e-run.sh` and is symlinked to `~/.claude/scripts/cele2e-run.sh` so both paths work.
- The cleanup script lives at `~/.claude/scripts/claude-oom-cleanup.sh` (harness-specific, not in this repo).
- The bus events `e2e.run.{started,completed,failed}.<runId>` are emitted by `cele2e run` itself — no custom integration required.
- The orphan-watchdog inside `cele2e-wait` was added in `@celilo/e2e@0.7.6` to protect the unintentional-orphan case (still useful for non-Claude callers).

## Management image is baked from install.sh

`cele2e build-infra` produces `celilo-e2e/management:latest` by running the published `install.sh` (from `modules/celilo-website/site/public/install.sh`) inside a vanilla Bun container, against simulated `celilo.computer` and a hand-rolled npm-compat registry that serves the `@celilo/*` workspace packages. If install.sh regresses, build-infra fails loudly with the script's own output.

Side effect: the install.sh path has continuous coverage via every test run, *and* the standalone regression test at `packages/e2e/tests/install-sh.test.ts`.

When build-infra fails at the bake step:

1. Run `cele2e run install-sh` — the focused regression test exercises the same path with cleaner failure output.
2. Inspect `modules/celilo-website/site/public/install.sh` for whatever changed.
3. If a workspace package fails to `bun pm pack` (missing files, broken `exports`, unresolved workspace dep), fix the source and rebuild — the pack step in `e2e-build` is the same `bun pm pack` real publishing uses, so a fix here also unblocks `npm publish`.

`celilo-e2e/management:vanilla` (the un-baked starting point) is preserved on the host so the install-sh test can reproduce the bake from scratch.
