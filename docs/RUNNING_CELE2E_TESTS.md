# Running cele2e e2e tests

## TL;DR

```sh
cele2e status                  # is the shared infra free? (exit 3 = busy)
cele2e doctor                  # is my environment sane? (run's implicit preflight)
cele2e run <test-name>         # run ONE test (foreground)
cele2e run --all               # run the FULL regression (every test)
cele2e run <test-name> --notify  # …and ping the desktop when it finishes
cele2e last --json             # {runId, resultsDir, total, passed, failed}
```

Runs touch a single shared Docker resource, so cele2e serializes them with a
machine-global lock (see **Concurrency** below). Just run `cele2e` directly —
there is no wrapper script anymore.

## `cele2e doctor` — the preflight

`run` calls `doctor` before it starts, and refuses rather than beginning a run
that cannot succeed. Each check exists because its absence was, at least once,
diagnosed as a product bug — they share a shape: the mistake is silent, and the
failure surfaces later and somewhere unrelated.

| check | catches | fix |
|---|---|---|
| `run-lock` | a busy holder, and the two states that used to look healthy: a **stale heartbeat** (below) and your own kept stack | wait, or `cele2e release` |
| `management-image` | the baked `celilo-e2e/management` images missing, or a bake that lost its `/startup.sh` Cmd — which leaves the ssh-keys volume empty and surfaces as `Cannot connect to root@<ip> with provided SSH key`, an error that reads as a network bug | `cele2e build-infra` |
| `base-images` | a base image absent locally *and* needed by an image that must be rebuilt — the state behind `failed to solve: ubuntu:22.04: … TLS handshake timeout`, which names the network but means a missing image | `docker pull <ref>` |
| `stale-containers` | `celilo-e2e-*` debris from a crashed run | `cele2e down` |
| `disk` | large reclaimable image space — **before** you reach for `docker image prune`, which deletes the base images the next build needs | prune containers by name |

Run it by hand any time; `--json` gives the full report and exits non-zero when
the environment is not runnable.

## Running the full regression (all tests)

After a cross-cutting change, run **every** Docker e2e test — both the module
suites (`modules/*/e2e/*.test.ts`) and the top-level ones (`e2e/tests/*.test.ts`)
— with one command:

```sh
cele2e list               # see exactly what --all will run (grouped, with counts)
cele2e run --all          # every module suite + top-level e2e/tests/
cele2e run --all-modules  # just the module suites (no top-level tests)
```

`cele2e run --all` resolves the repo root itself (via `E2E_INVOKE_CWD`), so it
works through the `./cele2e` wrapper's internal `cd` and is immune to which
directory you invoke it from. The whole suite is ~45–60 min; a single named test
is the right unit for iteration.

For a long run you don't want to babysit, fire it in the background (from Claude:
`Bash` with `run_in_background: true`) and add `--notify` for a banner on
completion.

## Concurrency — the run-lock

cele2e is a **single shared resource**: the shared infra is one global compose
project (`celilo-e2e-shared`) and each run's start-of-run cleanup tears down
every `celilo-e2e-*` container. To stop two actors (two Claude sessions, or a
session + a human) from clobbering each other, cele2e holds an exclusive
**run-lock** (`~/.cache/celilo-e2e/run.lock`) for the duration of any
`run` / `build-infra` / `up`.

- A second invocation while one is active **fails fast (exit 3)** naming the
  holder — its session (branch + worktree), test, and age.
- Poll before/while waiting: `cele2e status` (human) or `cele2e status --json`
  (`{free, holder}`; exit 0 = free, 3 = busy). When busy, wait and re-poll
  rather than forcing.
- A crashed holder's lock **self-heals** — on the same host, PID-liveness is
  authoritative, so the next run reclaims a dead holder's lock automatically.
- **A stale heartbeat with a live PID is flagged `SUSPECT`.** This is the one
  hang PID-liveness structurally cannot see: a wedged `docker build` blocks the
  event loop, so the process stays alive while its heartbeat stops. `status` and
  `doctor` print the heartbeat age and call it out; previously the only way to
  notice was comparing `beatAt` to wall-clock by hand, and two builds sat for
  ~20 and ~32 minutes before anyone did. cele2e does **not** kill it for you —
  inspect the pid, and `cele2e down` once you're sure.
- Override the holder label with `CELILO_E2E_SESSION=<name>` if the
  branch+worktree default isn't descriptive enough.

## Diagnostics — `--keep`

For deep debugging, run with `--keep` so the network stays up after the test:

```sh
cele2e run caddy-direct-internet --keep
```

The run-lock is then held in a **`kept` state** (it guards a stack that outlives
the process), so a subsequent `cele2e run` from **another session** refuses with
exit 3 rather than wiping that network.

Your **own** session's kept stack does not block you: the next `cele2e run` from
the same branch+worktree auto-releases it and says so. Refusing there protected
nobody — the only stack at risk was your own — and the refusal was easy to
misread as a finished run, since the previous run's results directory is still
sitting there looking like a clean pass. Use `--reuse` if you meant to run
against the kept stack rather than replace it.

When you're done:

```sh
cele2e release   # free the lock only (leaves the stack up)
cele2e down      # tear the stack down AND free the lock
```

Iterate against the kept stack without re-running from scratch:

```sh
cele2e run caddy-direct-internet --reuse   # reuses the kept network
docker ps --format '{{.Names}}' | grep celilo-e2e-
docker compose -f packages/e2e/config/docker-compose.test.yml -p <project> exec -T <container> bash -c '<cmd>'
```

## Reading the result

`cele2e run` prints its results directory **at the start and at the end**, and
records it machine-globally:

```sh
cele2e last          # runId, resultsDir, status, counts
cele2e last --json   # {runId, resultsDir, total, passed, failed, skipped, …}
```

**Never infer which directory was yours** from `ls -t results | head -1`. When a
run refuses to start, that returns the *previous* run's numbers — which look
exactly like a clean pass for a suite that never executed.

A staged suite's summary separates real failures from stages an earlier failure
blocked (`1 failed, 8 skipped (blocked by an earlier stage)`). Those stages are
guarded by `requireStage`, so one bad fixture line used to report as "9 failed"
in a 10-stage suite — nine counts of a defect that does not exist.

The structured payload is also on the bus:

```sh
celilo events tail --limit 5 | grep -A 8 "e2e.run.completed.<runId>"
```

`events tail` emits plain JSON on stdout, so it pipes into `jq` directly:

```sh
celilo events tail --limit 5 | jq '.[] | select(.type | startswith("e2e.run.completed")) | .payload'
```

The payload has `total`, `passed`, `failed`, `durationMs`, and `resultsDir`.
(cele2e generates a `runId` per invocation; CI can inject a known one via
`CELE2E_RUN_ID` to subscribe before launching.)

## Failure diagnosis

Per-test transcripts live at `results/<timestamp>/<test>/output.log`. They can be
megabytes of ANSI — **never `cat` one whole.** Safe shapes:

```sh
tail -30 results/<timestamp>/<test>/output.log | sed 's/\x1b\[[0-9;]*m//g'
grep -E "fail|Error|Traceback" results/<timestamp>/<test>/output.log | tail -10
```

## If Docker state is wedged

Start-of-run cleanup now removes **all** `celilo-e2e-*` containers, networks, and
volumes by name prefix, so a botched-mount orphan from a crashed or
different-path prior run self-heals on the next run. To nuke by hand anyway:

```sh
docker ps -aq --filter name=celilo-e2e | xargs -r docker rm -f
docker network ls --format '{{.Name}}' | grep '^celilo-e2e' | xargs -r docker network rm
docker volume prune -f
```

On macOS, run cele2e from a checkout under `~`, never `/private/tmp` — Docker
Desktop doesn't bind-mount unshared host paths, so a worktree there gets empty
bind-mounts and DNS never converges.

## Management image is baked from install.sh

`cele2e build-infra` produces `celilo-e2e/management:latest` by running the
published `install.sh` (from `modules/celilo-website/site/public/install.sh`)
inside a vanilla Bun container, against simulated `celilo.computer` and a
hand-rolled npm-compat registry that serves the `@celilo/*` workspace packages.
If install.sh regresses, build-infra fails loudly with the script's own output.

Side effect: the install.sh path has continuous coverage via every test run,
*and* the standalone regression test at `packages/e2e/tests/install-sh.test.ts`.

When build-infra fails at the bake step:

1. Run `cele2e run install-sh` — the focused regression test exercises the same
   path with cleaner failure output.
2. Inspect `modules/celilo-website/site/public/install.sh` for whatever changed.
3. If a workspace package fails to `bun pm pack` (missing files, broken
   `exports`, unresolved workspace dep), fix the source and rebuild — the pack
   step in `e2e-build` is the same `bun pm pack` real publishing uses, so a fix
   here also unblocks `npm publish`.

`celilo-e2e/management:vanilla` (the un-baked starting point) is preserved on the
host so the install-sh test can reproduce the bake from scratch.

### `--published`: bake from real npm instead of the sim

`cele2e build-infra --published` bakes `celilo-e2e/management:latest` with the
**published** `@celilo/cli@alpha` pulled from **real npm**, not the monorepo DEV
cli served by the sim registry. This is the image a monorepo-free npm consumer
actually gets, and it avoids the DEV-cli-only `system init` hang (ce-fo6).

Because the simulated topology has no route to `npmjs.org`, the published bake
runs a standalone vanilla container on the **default docker network** (real
internet): it moves the `@celilo` sim-scope override aside, deletes
`/root/.bun/install/global/bun.lock` (a stale monorepo-bake lock pins tarball
URLs to the sim registry and breaks every later `bun add -g`), installs from
real npm, writes the source-mount shim, then verifies `celilo --version` AFTER
the shim with no `/celilo` mount — the exact shipped path.

