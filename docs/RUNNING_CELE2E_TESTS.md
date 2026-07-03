# Running cele2e e2e tests

## TL;DR

```sh
cele2e status                  # is the shared infra free? (exit 3 = busy)
cele2e run <test-name>         # run ONE test (foreground)
cele2e run --all               # run the FULL regression (every test)
cele2e run <test-name> --notify  # …and ping the desktop when it finishes
```

Runs touch a single shared Docker resource, so cele2e serializes them with a
machine-global lock (see **Concurrency** below). Just run `cele2e` directly —
there is no wrapper script anymore.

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
- Override the holder label with `CELILO_E2E_SESSION=<name>` if the
  branch+worktree default isn't descriptive enough.

## Diagnostics — `--keep`

For deep debugging, run with `--keep` so the network stays up after the test:

```sh
cele2e run caddy-direct-internet --keep
```

The run-lock is then held in a **`kept` state** (it guards a stack that outlives
the process), so a subsequent `cele2e run` refuses with exit 3 rather than
wiping your network. When you're done:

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

`cele2e run` prints a summary and a `Full logs:` line pointing at
`results/<timestamp>/`. The structured payload is on the bus:

```sh
celilo events tail --limit 5 | sed 's/\x1b\[[0-9;]*m//g' | grep -A 8 "e2e.run.completed.<runId>"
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

