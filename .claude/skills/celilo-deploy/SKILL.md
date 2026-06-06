---
name: celilo-deploy
description: Drive a live-fleet celilo deploy / update from Claude with the detached-fire + completion-driven monitoring pattern, and answer any interview questions reactively via the event bus. Use when the user wants to run `celilo module deploy`, `celilo module update`, or `celilo system update` against the real fleet and have Claude monitor it to completion. Trigger phrases: "deploy <module>", "redeploy <module>", "module update", "system update", "/celilo-deploy", "ship <module> to the fleet".
user-invocable: true
allowed-tools:
  - Bash
  - Read
  - AskUserQuestion
---

# /celilo-deploy — fire a live deploy detached, monitor it cleanly

Drives `celilo module deploy` / `module update` / `system update` against the
**live fleet** (not e2e) using the same detached-fire + one-shot-watcher
discipline that `scripts/cele2e-run.sh` uses for tests. Codifies ISS-0024.

Two underlying tools — this skill is a thin orchestrator over them, never a
replacement:

- **`scripts/celilo-deploy.sh`** — fires the operation detached (`nohup … &
  disown`), appends a `=== EXIT <rc>` marker to a known log when done, and
  prints a stable `RUNID` / `LOG` / `RESULT_EVENT_TYPE` / `tail -f` contract.
- **`celilo events reply <query-id> <value-json>`** — answers ONE pending
  interview question on the bus by event id. The reactive responder primitive.

Arguments passed: `$ARGUMENTS`

---

## Dispatch on arguments

Parse `$ARGUMENTS`. Map it to a celilo operation:

| `$ARGUMENTS` shape                       | operation passed to the wrapper |
|------------------------------------------|---------------------------------|
| `module deploy <id>` (verbatim)          | `module deploy <id>`            |
| `module update <path> [path…]`           | `module update <path> …`        |
| `module update <bare-id> [bare-id…]`     | `module update modules/<id> …` (normalized) |
| `system update [flags]`                  | `system update [flags]`         |
| a bare module id, e.g. `technitium`      | `module deploy <id>` (inferred) |
| empty                                    | ask what to deploy              |

If you inferred `module deploy` from a bare id, say so in your first reply so
the operator can correct you.

**Normalize update targets to paths.** `module update` takes a **filesystem
path**, not a module id — a bare id like `technitium` is resolved as a relative
path and fails with a path-resolution error. So for any `module update` argument
that is a bare module id (matches `^[a-z0-9-]+$`, contains no `/`, and isn't an
existing path), rewrite it to `modules/<id>` before handing it to the wrapper.
Apply per-argument when several are given:

```
module update technitium caddy   →   module update modules/technitium modules/caddy
```

Leave explicit paths (`../modules/x`, `./foo`, anything with a `/`) untouched. If
an argument is neither a bare id nor a resolvable path, stop and ask the operator
rather than forwarding it verbatim.

---

## Step 1 — Pre-flight (before firing ANY operation)

**Live/e2e mutual exclusion — check this FIRST, for every operation.** celilo
refuses live deploys while e2e containers are up, but that guard fires *inside*
the deploy — a detached run would just die on it and you'd have to read the log
to discover why. Catch it before firing:

```bash
docker ps --format '{{.Names}}' | grep '^celilo-e2e-' && echo E2E-RUNNING || echo clean
```

If any `celilo-e2e-*` container is running, **STOP — do not fire.** Tell the
operator: live and e2e are mutually exclusive; they need to tear the e2e network
down first (`cele2e down`, or re-run the earlier test without `--keep`). This is
common after a `--keep` e2e run. Don't tear it down yourself — a kept network may
still matter to them; let them clear it.

**Config/infra validation (deploys only).** For `module deploy <id>`, also run:

```bash
./celilo module deploy <id> --preflight
```

Report the result; if it fails, surface it and don't fire. (`module update` /
`system update` have no `--preflight` — the e2e check above is their pre-flight.)

---

## Step 2 — Fire detached, surface the tail line FIRST

```bash
scripts/celilo-deploy.sh module deploy <id>
```

The wrapper prints `RUNID`, `LOG`, `EXIT_FILE`, `WAIT_FOR_MARKER`,
`RESULT_EVENT_TYPE`, and a `▶ TAIL WITH: tail -f <LOG>` line.

**Your very first response sentence after firing MUST include that `tail -f`
line on its own copy-pasteable line.** The run is detached; without it the
operator has zero view of progress. Don't bury it behind a status update.

Capture `LOG` and `RESULT_EVENT_TYPE` from the wrapper output for the next
steps. (Pass `--responder` to the wrapper only if you're driving a standalone
`module generate`, or after ISS-0025 makes the deploy probe-and-bail — see
"Interview questions" below.)

---

## Step 3 — Watch with ONE bounded, one-shot watcher

Arm exactly one watcher, via **`Bash` with `run_in_background: true`**:

```bash
SECONDS=0
until grep -q "=== EXIT" "<LOG>" 2>/dev/null || [ "$SECONDS" -ge 60 ]; do sleep 3; done
```

It returns when the operation **completes** (`=== EXIT` lands) OR after ~60s
(a check-in tick). When the background task notifies you it finished, go to
Step 4.

**The no-self-match rule — why this exact shape:**

- ✅ It greps the marker **text inside the log file**. That string can't
  appear in the watcher's own command line, so the watcher can't match
  itself.
- ❌ NEVER use `pgrep -f "celilo.*deploy"` (or any process-name match): the
  watcher's own command line contains "celilo deploy", so it always sees ≥1
  match, never exits, and becomes a zombie shell the harness tracks forever.
- ❌ NEVER use `tail -f … | grep` as the watcher: `tail -f` never exits on its
  own, so the harness tracks it live until a `TaskStop`. The bounded
  `until`-loop above is self-terminating — no `TaskStop` needed.
- ❌ NEVER layer a second watcher on top of the wrapper or a
  `run_in_background` deploy. One watcher. The bound (`SECONDS -ge 60`) is what
  lets you check for interview questions between rounds without a second
  watcher.

---

## Step 4 — On each watcher return, branch

Read whether the marker landed:

```bash
grep -q "=== EXIT" "<LOG>" && echo DONE || echo STILL-RUNNING
```

- **DONE** → go to Step 6 (result reading).
- **STILL-RUNNING** → the deploy is either working or waiting on an interview
  question. Run the pending-question check (Step 5). If there's a question,
  handle it; either way, re-arm the Step-3 watcher and wait again.

---

## Step 5 — Interview questions (the reactive responder loop)

A deploy that needs operator input emits `config.required.<m>.<k>` /
`secret.required.<m>.<k>` / `ensure.required.<p>.<id>` /
`aspect.required.<m>.<role>` on the bus and **waits forever** for a reply (no
timeout). Detect and answer them like this:

**1. Find unanswered questions on the bus:**

```bash
./celilo events tail --limit 40 | sed 's/\x1b\[[0-9;]*m//g'
```

Read the JSON. A question is an event whose `type` matches
`^(config|secret|ensure|aspect)\.required\.` and for which there is **no** event
with `type` == `<that-type>.reply` and `replyFor` == the question's `id`. The
question payload tells you `module`, `key`, `type`, `description`, and any
`options` / `pattern`. For `aspect.required.*` the payload carries the aspect
scope — `role`, `zones`, `triggers`, and `reason` (`no_approval` |
`scope_changed`) — so you can show the operator what consenting will run.

**2. Surface it to the operator and get the answer.** Use `AskUserQuestion`
(or plain conversation) — show the description, type, and any options. Never
invent a value. For secrets, confirm explicitly before setting one.

**3. Answer on the bus** with the query event's `id`, value JSON-encoded per
its declared type:

```bash
./celilo events reply <id> '"example.net"'      # config string
./celilo events reply <id> '8080'                 # config integer
./celilo events reply <id> '["a.org","b.org"]'    # config array
./celilo events reply <id> '"s3cr3t"'             # secret (written off-bus, acked)
./celilo events reply <id> '{"config.x":"v","secret.y":"v"}'   # ensure, keyed by input target
./celilo events reply <id> 'true'                 # aspect consent — approve ('false' refuses)
```

`events reply` introspects the query's family: config → replies `{value}`;
secret → writes the value to the encrypted store out-of-band then replies
`{acknowledged:true}` (the value never lands on the bus); ensure → config
targets go in `values`, secret targets written off-bus; aspect → replies
`{consented}` (a JSON boolean — `true` approves the base-module aspect, `false`
refuses it; the deploy records the decision and won't re-prompt a refusal). A
reply for an already-answered query returns `status: "already-answered"` —
harmless, move on. **Run `events reply` with the same celilo invocation/env
(data dir) as the deploy**, so they share the bus and secret store.

After replying, the deploy resumes. Re-arm the Step-3 watcher.

**Probe note:** today the deploy path does NOT probe for a responder — it just
hangs until you reply, which is what this loop relies on. If you're driving a
standalone `module generate`, or once ISS-0025 makes the deploy probe-and-bail,
fire with `scripts/celilo-deploy.sh --responder …` so the bundled
probe-answerer satisfies the probe while real questions still flow to
`events reply`.

---

## Step 6 — Read the result and report

```bash
cat "<EXIT_FILE>"                                            # 0 = success
./celilo events tail --limit 10 | sed 's/\x1b\[[0-9;]*m//g' \
  | grep -A 8 "<RESULT_EVENT_TYPE>"                          # structured payload
```

- On success: read `deploy.completed.<id>` for `durationMs`; confirm final
  state with `./celilo module status <id>` (or `module list`).
- On failure (non-zero exit, or a `deploy.failed.<id>` event): `tail -40
  "<LOG>"` (never `cat` a big log) to find the cause.

**End your turn with user-facing text** — the operator can't see the detached
run. State: succeeded/failed, the module(s), the duration, and the next step.
For `system update`, the result spans multiple `deploy.completed.*` events;
list each module's outcome.

---

## Driving a REMOTE management plane (over SSH)

Steps 1–6 assume Claude is **co-located** with the plane — `./celilo`,
`scripts/celilo-deploy.sh`, and `./celilo events reply` all hit the same local
bus + data dir. Sometimes the plane is a **different box reached over SSH**: the
celilo-mgr migration is the canonical case (Claude on `turnip` driving a deploy
on the Pi at `10.0.120.10`), and after any cutover the operator may drive the new
plane from a laptop. The pattern is identical; only *where the commands run*
changes.

**The one rule that makes this safe:** every celilo command — the deploy, the
`events tail`, AND the `events reply` — runs **ON the target box as its celilo
user**, never via the local `./celilo` (which would answer the *wrong* system's
bus). On a deb box that's `sudo -u celilo celilo …` (state is `/var/celilo`,
owned by the `celilo` user). There's no `scripts/celilo-deploy.sh` on a deb box,
so you detach by hand.

- **Same-box / same-user invariant** — the remote analog of Step 5's "same data
  dir" rule. The deploy and its `events reply` must be the *same* celilo user on
  the *same* box, or they don't share the bus + secret store and the reply never
  reaches the waiting question.
- **Fire detached so the SSH returns immediately.** A deploy that blocks on an
  interview must NOT hold your SSH session open — otherwise you can't answer it
  (you'd be stuck in the very session that's hanging). `nohup … & disown
  </dev/null` is mandatory:

  ```bash
  ssh <host> 'sudo -u celilo bash -s' <<'EOF'
  L=/tmp/celilo-deploy-<id>.log
  nohup bash -c "celilo module deploy <id>; echo \"=== EXIT \$?\" >> $L" \
    >> "$L" 2>&1 </dev/null & disown
  echo "fired; LOG=$L"
  EOF
  ```

- **Surface the tail line FIRST**, in its remote form:

  ```
  ▶ TAIL WITH:  ssh <host> sudo -u celilo tail -f /tmp/celilo-deploy-<id>.log
  ```

- **One bounded, one-shot, log-marker watcher** (Bash, `run_in_background`) — run
  the loop ON the remote via a single SSH; same no-self-match / no-`pgrep` /
  no-`tail -f` rule as Step 3:

  ```bash
  ssh <host> 'until grep -q "=== EXIT" /tmp/celilo-deploy-<id>.log 2>/dev/null \
    || [ "$SECONDS" -ge 60 ]; do sleep 3; done'
  ```

- **Answer interviews proactively on the remote bus.** Between watcher returns,
  read the *target's* bus and reply *there* so a waiting deploy doesn't hang
  forever. Everything in Step 5 (value encoding by family, secrets written
  off-bus, aspect consent, `already-answered` is harmless) applies verbatim — it
  just runs over SSH:

  ```bash
  ssh <host> 'sudo -u celilo celilo events tail --limit 40' | sed 's/\x1b\[[0-9;]*m//g'
  # find an unanswered (config|secret|ensure|aspect).required.* → surface to the
  # operator (AskUserQuestion) → then reply on the SAME box/user:
  ssh <host> "sudo -u celilo celilo events reply <id> '\"example.net\"'"
  ```

  Confirm secrets with the operator before replying; the value lands in the
  **remote** box's encrypted store, never on the bus.

- **Read the result on the remote:**

  ```bash
  ssh <host> 'grep "=== EXIT" /tmp/celilo-deploy-<id>.log; sudo -u celilo celilo module status <id>'
  ```

The Step-1 e2e mutual-exclusion check is moot on a dedicated remote mgmt box (no
e2e runs there), but `--preflight` still applies — run it on the remote too.

---

## Hard rules

- Surface the `tail -f <LOG>` line in your first sentence after firing.
- One watcher, bounded + one-shot, log-marker grep only. No `pgrep`, no
  `tail -f` watcher, no second/redundant watcher.
- Never invent interview answers; ask the operator. Confirm before setting a
  secret.
- Always finish with user-facing pass/fail + next-step text.
- This is the LIVE fleet — there's no e2e cleanup and no rebuild step; don't
  copy those from the cele2e flow.
- When the plane is **remote** (over SSH), run the deploy AND its `events reply`
  on that box as its celilo user (`sudo -u celilo celilo …`) — never the local
  `./celilo`. Fire detached (`nohup … & disown </dev/null`) so the SSH returns
  and you can answer interviews from a fresh connection. See "Driving a REMOTE
  management plane."
