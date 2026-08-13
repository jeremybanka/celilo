/**
 * Recurrence gate for ISS-0127 — every operator CLI command must be drivable
 * without a TTY.
 *
 * The canonical input mechanism is the event-bus interview (see
 * openspec/specs/headless-cli-interview/spec.md): commands ask their questions via
 * `askInterview`/`askText`/`askSelect`/`askMultiselect`/`askConfirm` from
 * `services/bus-interview`, which a headless responder (`events respond
 * --values` / `events reply`) can answer. A terminal prompt is reduced to ONE
 * renderer of a bus question (the terminal-responder), never an input path a
 * command calls directly.
 *
 * This test statically scans every `src/cli/commands/*.ts` and FAILS if a
 * command file reaches for a direct input path — the interactive `prompts.ts`
 * helpers (`promptText` / `promptPassword` / `promptConfirm`), or the
 * `@clack/prompts` package that used to provide them. The only exception is
 * the SECRET_PROMPT_ALLOWLIST below: commands that legitimately keep a LOCAL
 * masked `password` prompt for a service credential that ALSO has a flag/env
 * headless path (design decision D7).
 *
 * The `@clack/prompts` arm is now historical — the package was removed
 * tree-wide in celilo#699 and `packages/e2e/tests/no-clack-imports.test.ts`
 * keeps it out. It is kept here because this scan is about input paths in
 * command files, and a reintroduction should fail both gates, not one.
 *
 * If this test fails on a file you added: route its prompts through
 * `askInterview` (the bus) — see openspec/specs/headless-cli-interview/spec.md. Only a secret
 * password prompt that ALSO has a flag/env fallback may stay; if so, add the
 * file to SECRET_PROMPT_ALLOWLIST with an inline comment naming the secret and
 * its flag/env.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const COMMANDS_DIR = join(import.meta.dir, '..', '..', 'src', 'cli', 'commands');

/**
 * Commands permitted to keep a LOCAL masked `password` prompt because the same
 * secret is also resolvable via a flag/env path (D7). Each entry MUST name the
 * secret and its flag/env so a future reviewer can confirm the headless path
 * still exists.
 *
 * Currently EMPTY: the two `service add` flows and `storage add s3` route their
 * credential reads through the shared `cli/service-credential.ts` helper
 * (flag → env → TTY password prompt → fail-fast), which lives OUTSIDE
 * `commands/` and so isn't scanned. No command file holds a direct input
 * path. Keep this list minimal — prefer the shared helper over a per-command
 * password prompt.
 */
const SECRET_PROMPT_ALLOWLIST: Record<string, string> = {
  // 'example-command.ts': 'EXAMPLE_SECRET via --example-secret / $EXAMPLE_SECRET',
};

/** Match a real `import ... '@clack/prompts'` statement, not a mention in a comment. */
const CLACK_IMPORT = /import[^;]*from\s*['"]@clack\/prompts['"]/;

/** Match an import of an interactive helper from the local `../prompts` module. */
const PROMPTS_HELPER_IMPORT =
  /import\s*\{[^}]*\b(promptText|promptPassword|promptConfirm)\b[^}]*\}\s*from\s*['"]\.\.\/prompts['"]/;

function listCommandFiles(): string[] {
  return readdirSync(COMMANDS_DIR)
    .filter((f) => f.endsWith('.ts'))
    .filter((f) => !f.endsWith('.test.ts'));
}

describe('ISS-0127 recurrence gate — every command is headlessly drivable', () => {
  const files = listCommandFiles();

  test('command files exist to scan', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    test(`${file} routes prompts through the event bus (no direct prompt input)`, () => {
      const source = readFileSync(join(COMMANDS_DIR, file), 'utf8');
      const usesClack = CLACK_IMPORT.test(source);
      const usesPromptHelper = PROMPTS_HELPER_IMPORT.test(source);

      if (!usesClack && !usesPromptHelper) {
        return; // clean — fully bus-driven (or no input at all)
      }

      const allowReason = SECRET_PROMPT_ALLOWLIST[file];
      const guidance = `${file} imports a direct prompt input path. Route prompts through askInterview (bus) — see openspec/specs/headless-cli-interview/spec.md; only secret password prompts with a flag/env fallback may stay, add to SECRET_PROMPT_ALLOWLIST.`;

      expect(allowReason, guidance).toBeDefined();
    });
  }

  test('SECRET_PROMPT_ALLOWLIST entries still exist as command files', () => {
    // A stale allow-list entry (file renamed/removed) silently widens the gate.
    for (const file of Object.keys(SECRET_PROMPT_ALLOWLIST)) {
      expect(files, `Allow-listed ${file} no longer exists — remove the stale entry`).toContain(
        file,
      );
    }
  });
});
