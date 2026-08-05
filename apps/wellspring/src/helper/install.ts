/**
 * §8.4 / §8.5 — `ws install-helper`.
 *
 * A malformed `sudoers` file can lock the operator out of `sudo` entirely, so
 * the ordering here is the whole point and is not negotiable:
 *
 *   1. write the candidate entry to a TEMPORARY file;
 *   2. `visudo -c -f` that temporary file;
 *   3. only on success, place it in `/etc/sudoers.d`.
 *
 * At no point is an unvalidated file in `/etc/sudoers.d`. If validation fails,
 * `sudoers` state is untouched and the install aborts.
 *
 * The plan is a pure function so the ordering is testable without root, and so
 * the operator can be shown exactly what will run before anything runs.
 */

import { readFileSync } from 'node:fs';
import { HELPER_PATH, SUDOERS_PATH, isSafeUsername, sudoersLine } from './guard';

export interface InstallStep {
  /** What this step is for, in the operator's terms. */
  describe: string;
  argv: readonly string[];
  /** True when this step changes system state. */
  mutates: boolean;
  /**
   * Feed the sudoers content to this step's stdin.
   *
   * DECLARED, not inferred. The runner used to sniff argv for `/dev/stdin`,
   * so switching the staging tool from `install` to `tee` silently stopped
   * supplying stdin — `tee` wrote a ZERO-BYTE file, `visudo` validated it
   * (an empty sudoers file is valid), every step exited 0, and the installer
   * reported success over a rule that did not exist.
   */
  stdin?: boolean;
}

export type InstallPlan =
  | { ok: true; steps: InstallStep[]; sudoersContent: string }
  | { ok: false; reason: string };

/** Temp location for the candidate entry. Never inside /etc/sudoers.d. */
export const SUDOERS_STAGING = '/tmp/wellspring-sudoers-candidate';

/**
 * PURE — the exact sequence `install-helper` will run.
 *
 * `builtHelperPath` is the compiled `ws-helper` produced by the build; it is
 * installed rather than copied so ownership and mode are set atomically by
 * `install(1)` instead of in a window where the file exists writable.
 */
export function planInstall(username: string, builtHelperPath: string): InstallPlan {
  if (!isSafeUsername(username)) {
    return { ok: false, reason: `refusing to write an unsafe username into sudoers: ${username}` };
  }
  const sudoersContent = sudoersLine(username);

  return {
    ok: true,
    sudoersContent,
    steps: [
      {
        describe: 'Confirm /etc/sudoers includes the drop-in directory (needs root to read)',
        // Any path ending in sudoers.d. macOS spells it `/private/etc/sudoers.d`
        // (/etc is a symlink to /private/etc), and demanding the literal
        // `/etc/sudoers.d` refuses a perfectly good install — observed on the
        // operator's machine. Matching the suffix survives either spelling.
        argv: [
          '/usr/bin/grep',
          '-qE',
          '^[[:space:]]*[@#]includedir[[:space:]]+[^[:space:]]*/sudoers\\.d[[:space:]]*$',
          '/etc/sudoers',
        ],
        mutates: false,
      },
      {
        describe: `Install the helper root-owned and not user-writable at ${HELPER_PATH}`,
        argv: [
          '/usr/bin/install',
          '-d',
          '-o',
          'root',
          '-g',
          'wheel',
          '-m',
          '0755',
          '/usr/local/libexec',
        ],
        mutates: true,
      },
      {
        describe: 'Place the helper binary',
        argv: [
          '/usr/bin/install',
          '-o',
          'root',
          '-g',
          'wheel',
          '-m',
          '0755',
          builtHelperPath,
          HELPER_PATH,
        ],
        mutates: true,
      },
      {
        // Staged OUTSIDE /etc/sudoers.d — an unvalidated file in that directory
        // is read by sudo, and a malformed one can lock the operator out.
        //
        // `tee`, not `install /dev/stdin`: install(1) requires a regular file
        // and refuses a pipe with "Inappropriate file type or format" (exit
        // 71). Observed on the operator's machine, which is why the mode is
        // set as a separate step below rather than by install's -m.
        describe: 'Stage the sudoers entry outside /etc/sudoers.d',
        argv: ['/usr/bin/tee', SUDOERS_STAGING],
        mutates: true,
        stdin: true,
      },
      {
        // `visudo -c` PASSES on an empty file, so it cannot catch a staging
        // step that wrote nothing. This is the check that can.
        describe: 'Confirm the staged entry is not empty (visudo accepts an empty file)',
        argv: ['/bin/test', '-s', SUDOERS_STAGING],
        mutates: false,
      },
      {
        describe: 'Restrict the staged entry to root before it is validated',
        argv: ['/bin/chmod', '0440', SUDOERS_STAGING],
        mutates: true,
      },
      {
        describe: 'VALIDATE the staged entry before it can affect sudo',
        argv: ['/usr/sbin/visudo', '-c', '-f', SUDOERS_STAGING],
        mutates: false,
      },
      {
        describe: `Place the validated entry at ${SUDOERS_PATH}`,
        argv: ['/bin/mv', SUDOERS_STAGING, SUDOERS_PATH],
        mutates: true,
      },
    ],
  };
}

/** PURE — the index of the validation step, so tests can assert the ordering. */
export function validationStepIndex(steps: readonly InstallStep[]): number {
  // endsWith, not includes: argv[0] is the absolute path `/usr/sbin/visudo`,
  // and Array.includes is an exact-element match.
  return steps.findIndex((s) => s.argv.some((a) => a.endsWith('/visudo')));
}

/** PURE — the index of the step that puts the entry where sudo reads it. */
export function placementStepIndex(steps: readonly InstallStep[]): number {
  return steps.findIndex((s) => s.mutates && s.argv.includes(SUDOERS_PATH));
}

/**
 * PURE — a human-readable rendering of the plan.
 *
 * Shown before anything runs. This installs a permanent passwordless-root path;
 * the operator gets to read exactly what that means before agreeing to it, not
 * a summary of it.
 */
export function renderPlan(plan: InstallPlan): string {
  if (!plan.ok) return `Cannot install: ${plan.reason}`;
  const lines = [
    'ws install-helper will run, as root:',
    '',
    ...plan.steps.map((s, i) => `  ${i + 1}. ${s.describe}\n     ${s.argv.join(' ')}`),
    '',
    'The sudoers entry it installs is exactly:',
    '',
    `  ${plan.sudoersContent.trim()}`,
    '',
    'RESIDUAL RISK, stated rather than buried: this is a PERMANENT passwordless-root',
    "path on this machine. Its safety rests entirely on the helper's argument",
    'validation and on the helper file staying root-owned and not user-writable.',
    'That is why the verb set is closed and small, the helper never invokes a shell,',
    'and `ws` re-verifies ownership and mode before every privileged call.',
  ];
  return lines.join('\n');
}

/** One executed step, for reporting what actually happened. */
export interface StepOutcome {
  step: InstallStep;
  code: number;
  stderr: string;
}

export type InstallOutcome =
  | { ok: true; performed: StepOutcome[] }
  | { ok: false; reason: string; performed: StepOutcome[] };

/**
 * I/O — run the plan. Must already be root.
 *
 * Aborts on the FIRST failure and reports exactly which steps ran, because a
 * partially-applied install is a state the operator has to be able to reason
 * about. In particular: if validation fails, no sudoers file was placed, and
 * saying so plainly is the difference between "nothing happened" and a quiet
 * afternoon wondering.
 */
export async function runInstall(plan: InstallPlan): Promise<InstallOutcome> {
  const performed: StepOutcome[] = [];
  if (!plan.ok) return { ok: false, reason: plan.reason, performed };

  for (const step of plan.steps) {
    const needsStdin = step.stdin === true;
    let code: number;
    let stderr: string;
    try {
      const proc = Bun.spawn({
        cmd: [...step.argv],
        stdin: needsStdin ? new TextEncoder().encode(plan.sudoersContent) : 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      stderr = await new Response(proc.stderr).text();
      code = await proc.exited;
    } catch (error) {
      // A missing binary throws from spawn rather than returning non-zero. An
      // installer that dies with a stack trace mid-plan tells the operator
      // nothing about what ran and what did not — which is the one thing they
      // need when the plan touches sudoers.
      code = -1;
      stderr = error instanceof Error ? error.message : String(error);
    }
    performed.push({ step, code, stderr });

    if (code !== 0) {
      const isIncludeCheck = step.argv.includes('/etc/sudoers');
      return {
        ok: false,
        performed,
        reason: isIncludeCheck
          ? '/etc/sudoers does not include /etc/sudoers.d, so a file placed there would never be read. Nothing was changed.'
          : `step failed: ${step.describe} (exit ${code})${stderr.trim() ? ` — ${stderr.trim()}` : ''}`,
      };
    }
  }
  // VERIFY THE OUTCOME, not the exit codes. Every step above can succeed while
  // the thing they exist to produce does not — which is exactly what happened:
  // a zero-byte sudoers file that `visudo` was happy with.
  const placed = readPlacedEntry();
  if (placed === null) {
    return { ok: false, performed, reason: `nothing was placed at ${SUDOERS_PATH}` };
  }
  if (placed.trim() !== plan.sudoersContent.trim()) {
    return {
      ok: false,
      performed,
      reason: `${SUDOERS_PATH} does not contain the expected entry (got ${placed.length} bytes). The rule is NOT in effect.`,
    };
  }
  return { ok: true, performed };
}

/** I/O — read back what actually landed. Null when absent or unreadable. */
export function readPlacedEntry(): string | null {
  try {
    return readFileSync(SUDOERS_PATH, 'utf-8');
  } catch {
    return null;
  }
}
