# @celilo/cli-display

## 0.2.0

### Minor Changes

- eb0dcbd: Remove `@clack/prompts` and separate stdout from stderr (celilo#699).

  Its prompting role was already obsolete — interactive decisions belong on the
  event-bus interview, and `headless-drivable.test.ts` already forbade command
  files from importing it. What remained was decoration that cost us:

  - It wrote to **stdout**, so diagnostics and results shared a stream.
    `src/test-utils/cli.ts` said so twice, in a comment, and concatenated both
    streams to cope.
  - Its `│  ` line prefix made `line.startsWith('<module-id> ')` over
    `celilo module list` match nothing — read in celilo#695 as a MISSING MODULE
    rather than as a parse failure, at the cost of a full e2e run.
  - It read keypresses off a non-TTY stdin, so it either hung
    (`commands/module-remove.ts` carried a workaround) or took the next newline
    as a submit at the default, indistinguishable from a human's answer.

  `@celilo/cli-display` gains the replacement: `text`/`password`/`confirm`/
  `select`/`multiselect` prompts (raw-mode, cursor movement, submit-time
  validation, per-keystroke tokenization so a paste can't be swallowed),
  `intro`/`outro`/`note`/`cancel`/`log.*` message chrome, and colour now gated on
  `NO_COLOR` → `FORCE_COLOR` → `stderr.isTTY` instead of being emitted
  unconditionally.

  The contract is now: **stdout carries the command's result, verbatim; stderr
  carries everything else.** A prompt on a non-TTY raises `PromptUnavailableError`
  immediately rather than hanging or guessing.

  Behaviour change worth naming: `celilo module remove` no longer has a separate
  non-TTY branch that continued past an `on_uninstall` hook failure without
  asking. It now asks the same way on a TTY or not — over the bus interview, which
  a headless responder can answer and which fails fast when none is listening.
  Automation that wants the old behaviour passes `--force`.

  Gates: `packages/e2e/tests/no-clack-imports.test.ts` fails on any reintroduced
  import or dependency tree-wide, and `apps/celilo/src/cli/stdout-is-undecorated.test.ts`
  asserts `module list` parses with a plain `startsWith`, that stdout carries no
  box-drawing or ANSI, and that a failing command's diagnostic stays off stdout.

## 0.1.10

### Patch Changes

- 5cf6821: Lint and typecheck every directory that ships code, not just the two apps
  (celilo#582).

  CI's biome and tsc gates named `apps/celilo` and `apps/wellspring` by hand, so
  `packages/*` — the code that runs on the fleet — was never inspected by either.
  This clears the ~290 lint violations and 17 type errors that accumulated there
  and adds a whole-repo gate so the next one fails its own PR.

  Behaviour changes worth naming:

  - `@celilo/capabilities` test files were never typechecked at all (`tsconfig`
    lacked `bun-types`, so every `bun:test` import was an unresolved module). They
    are now.
  - `@celilo/capabilities` `caddyfile.test.ts` matched on `[^]*?` — a negated
    _empty_ character class, which matches anything — now `[\s\S]*?`.
  - `@celilo/event-bus` `subscribe()` throws if the row it just wrote cannot be
    read back, instead of returning a non-null-asserted value.
  - `@celilo/cli`'s module-types generator emits `Record<string, never>` for a
    module with no config surface (`= {}` means "any non-nullish value", the
    opposite), and no longer emits trailing whitespace that made a formatter run
    turn `celilo module types check` red.

  Everything else is formatting and lint-rule compliance.
