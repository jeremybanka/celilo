/**
 * The recurrence gate for openspec/changes/unified-management-no-ssh/proposal.md:
 * **modules never hand-build SSH, and the one sanctioned raw-exec path is
 * always justified in writing.**
 *
 * ONE definition of the rules, used by both enforcement points:
 *
 *   - `apps/celilo/src/policy/no-hand-built-ssh.test.ts` — every in-repo module,
 *     on every `bun test`.
 *   - `apps/celilo/src/module/packaging/build.ts` — every `.netapp` at the
 *     moment it is packaged, including modules that never pass through this
 *     repo's CI (`bun run publish` is a documented escape hatch and runs no
 *     tests).
 *
 * Deliberately not two copies. The types this repo keeps re-learning that
 * lesson on — `HookName` (celilo#821), `HookContext` — were duplicated
 * declarations that drifted silently because nothing fails when two copies
 * disagree. A scan rule is worse: the duplicate that drifts is the one that
 * stops catching things, and a gate that stops catching things looks exactly
 * like a gate with nothing to catch.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export interface ScanViolation {
  /** Path as the operator should see it — relative to the scanned root. */
  file: string;
  /** 1-based line number of the offending line. */
  line: number;
  /** Short rule name, e.g. `raw ssh invocation`. */
  rule: string;
  /** What to do instead. */
  hint: string;
}

/**
 * How far above a `runAppCommand*` call the justification may sit.
 *
 * Calibrated against the real call sites rather than guessed: the convention is
 * a comment block directly above the call, but a call wrapped in `waitFor(() =>
 * …)` puts the justification above the ENCLOSING statement, a few lines up. A
 * window covers both without needing to parse TypeScript. Eight lines is the
 * widest real gap plus headroom; wide enough to miss nothing legitimate, narrow
 * enough that an unrelated hatch elsewhere in the function cannot launder a
 * fresh call.
 */
const ESCAPE_HATCH_LOOKBACK_LINES = 8;

const PATTERN_RULES: Array<{ rule: string; re: RegExp; hint: string }> = [
  {
    rule: 'raw ssh invocation (StrictHostKeyChecking)',
    re: /StrictHostKeyChecking/,
    hint: 'Use a remote-ops primitive (remoteExec/probe/serviceCtl/…). See MODULE_PRIMITIVES.md.',
  },
  {
    rule: 'raw ssh invocation (ssh … root@)',
    re: /\bssh\s+(?:-\S+\s+|\S*root@)/,
    hint: 'Use a remote-ops primitive, not a hand-built ssh string. See MODULE_PRIMITIVES.md.',
  },
  {
    rule: "'ssh2' import",
    re: /(?:from|require\()\s*['"]ssh2['"]/,
    hint: 'Modules never open their own SSH connection — use the primitives. See MODULE_PRIMITIVES.md.',
  },
];

/** A `runAppCommand(` / `runAppCommandWithSecret(` CALL — not the import. */
const RAW_EXEC_CALL = /\brunAppCommand(?:WithSecret)?\s*\(/;

const ESCAPE_HATCH_MARKER = /escape-hatch:/;

/**
 * Scan one file's source. Pure — takes the text, returns the violations, so it
 * is testable without a filesystem and reusable over a staged package.
 */
export function scanModuleScriptSource(file: string, source: string): ScanViolation[] {
  const violations: ScanViolation[] = [];
  const lines = source.split('\n');

  lines.forEach((text, i) => {
    for (const { rule, re, hint } of PATTERN_RULES) {
      if (re.test(text)) violations.push({ file, line: i + 1, rule, hint });
    }

    if (!RAW_EXEC_CALL.test(text)) return;
    const from = Math.max(0, i - ESCAPE_HATCH_LOOKBACK_LINES);
    const justified = lines.slice(from, i).some((l) => ESCAPE_HATCH_MARKER.test(l));
    if (!justified) {
      violations.push({
        file,
        line: i + 1,
        rule: 'unjustified raw-exec escape hatch',
        hint:
          'runAppCommand* is the ONLY sanctioned raw-exec path and every call site must say why ' +
          'no capability, HTTP or converge path exists. Add an `// escape-hatch: …` comment ' +
          'immediately above the call. See MODULE_PRIMITIVES.md.',
      });
    }
  });

  return violations;
}

/**
 * Every production `.ts` under a module's `scripts/` — excluding tests and
 * `node_modules`.
 *
 * The exclusion is load-bearing, not tidiness: the shipped closure bundles
 * `@celilo/capabilities`, whose `remote.ts` builds the `ssh … root@` string
 * that every one of these rules exists to keep OUT of module code. Scanning it
 * would fail every module in the fleet on the implementation of the primitives
 * they were told to use.
 */
export function moduleScriptFiles(scriptsDir: string): string[] {
  if (!existsSync(scriptsDir) || !statSync(scriptsDir).isDirectory()) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules') continue;
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) out.push(p);
    }
  };
  walk(scriptsDir);
  return out;
}

/**
 * Scan a module directory (the one holding `manifest.yml`). Returns every
 * violation in its `scripts/`, with paths relative to `moduleDir`.
 */
export function scanModuleDirectory(moduleDir: string): ScanViolation[] {
  return moduleScriptFiles(join(moduleDir, 'scripts')).flatMap((f) =>
    scanModuleScriptSource(relative(moduleDir, f), readFileSync(f, 'utf-8')),
  );
}

/** Render violations for a test failure message or a refused publish. */
export function formatViolations(violations: ScanViolation[]): string {
  return violations.map((v) => `  ${v.file}:${v.line}\n    → ${v.rule}. ${v.hint}`).join('\n');
}
