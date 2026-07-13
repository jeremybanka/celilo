/**
 * `celilo apt-upgrade` — upgrade the deb-installed celilo packages and apply
 * pending DB migrations. The management server (celilo-bootstrap) installs
 * celilo via apt, so keeping it current means the apt chain, not `bun update -g`
 * (that path is `system update`'s self-update, for npm-global installs).
 *
 * Steps (ISS-0100 — the postinst does NOT auto-apply migrations):
 *   1. apt-get update
 *   2. apt-get -y --only-upgrade install celilo celilo-bootstrap
 *   3. a FRESH `celilo system migrate` — spawned as the just-installed binary so
 *      the new version's migrations run, not the ones loaded in this process.
 *
 * This is the RW target behind the MCP's `celilo_apt_upgrade` tool. It runs as
 * the celilo user (via api-serve); the apt steps sudo to root, gated by the
 * scoped /etc/sudoers.d/celilo-apt-upgrade grant that celilo-bootstrap ships.
 */

import { spawnSync } from 'node:child_process';
import type { CommandResult } from '../types';

/** Wrapper the deb installs; the fresh migrate step runs the upgraded binary. */
const CELILO_BIN = '/usr/local/bin/celilo';

/** One command to run in the chain — argv plus a human label for output. */
interface Step {
  label: string;
  argv: string[];
}

const STEPS: Step[] = [
  { label: 'apt-get update', argv: ['sudo', 'apt-get', 'update'] },
  {
    label: 'apt-get upgrade celilo, celilo-bootstrap',
    argv: ['sudo', 'apt-get', '-y', '--only-upgrade', 'install', 'celilo', 'celilo-bootstrap'],
  },
  { label: 'apply DB migrations', argv: [CELILO_BIN, 'system', 'migrate'] },
];

/** Run one argv, inheriting stdio so its output streams through api-serve. */
export type StepRunner = (argv: string[]) => { status: number | null };

const defaultRunner: StepRunner = (argv) => spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' });

export async function handleAptUpgrade(
  _args: string[],
  _flags: Record<string, string | boolean>,
  runStep: StepRunner = defaultRunner,
): Promise<CommandResult> {
  for (const step of STEPS) {
    process.stdout.write(`\n▸ ${step.label}\n`);
    const { status } = runStep(step.argv);
    if (status !== 0) {
      return {
        success: false,
        error: `apt-upgrade failed at "${step.label}" (exit ${status ?? 'signal'}). Nothing further was run.`,
      };
    }
  }
  return {
    success: true,
    message: 'celilo apt packages upgraded and migrations applied.',
  };
}
