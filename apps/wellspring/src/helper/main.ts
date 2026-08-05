/**
 * `ws-helper` — the privileged helper. A SEPARATE artifact from `ws`.
 *
 * Separate because `ws` lives in a user-writable path: naming it in a NOPASSWD
 * rule would hand root to anything able to write that file. This binary is
 * installed root-owned to a fixed path and is the only thing `sudoers` names.
 *
 * It does four things and nothing else:
 *   1. take a verb and arguments from argv — never from a shell string;
 *   2. discover live system state to validate against;
 *   3. validate, rejecting non-zero without acting;
 *   4. `execve` a fixed argv built by the validator.
 *
 * There is **no shell anywhere in this file**. Every invocation is an argument
 * array. There is no string to escape and therefore no escaping bug.
 */

import { readdirSync } from 'node:fs';
import { type LiveState, validate } from './verbs';

/** Where wg-quick configs live; a tunnel is valid only if one exists. */
const WG_CONFIG_DIRS = [
  '/etc/wireguard',
  '/opt/homebrew/etc/wireguard',
  '/usr/local/etc/wireguard',
];

/**
 * Run a command with no shell. Returns its exit code.
 *
 * `detached` is defensible on its own terms: `wg-quick up` backgrounds a route
 * monitor whose EXIT trap tears the tunnel down, and a helper that starts
 * something long-lived should not tie it to the caller's process group or
 * stdio — here the caller's stdio is a pipe from a process that exits moments
 * later.
 *
 * UNCONFIRMED, deliberately noted: this was added after observing a tunnel
 * disappear seconds after `ws remediate` started it. That observation turned
 * out to be confounded — the operator was shutting the tunnel down by hand each
 * time, because it rewrites DNS to an unreachable resolver and cut their
 * internet. So there may have been no bug here at all. The change is kept
 * because it is correct regardless; it is NOT evidence that anything was fixed.
 * Confirming it needs a deliberate window where a live tunnel costs nothing.
 */
async function exec(argv: readonly string[]): Promise<number> {
  const proc = Bun.spawn({
    cmd: [...argv],
    stdin: 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
    detached: true,
  });
  const code = await proc.exited;
  proc.unref();
  return code;
}

/** I/O — the live state the validator checks against. */
export function readLiveState(): LiveState {
  const tunnels: string[] = [];
  for (const dir of WG_CONFIG_DIRS) {
    try {
      for (const entry of readdirSync(dir)) {
        if (entry.endsWith('.conf')) tunnels.push(entry.slice(0, -'.conf'.length));
      }
    } catch {
      // Directory absent — not every machine has every config location.
    }
  }
  return { services: readServices(), tunnels };
}

function readServices(): string[] {
  try {
    const proc = Bun.spawnSync({
      cmd: ['/usr/sbin/networksetup', '-listallnetworkservices'],
      stdout: 'pipe',
      stderr: 'ignore',
    });
    return new TextDecoder()
      .decode(proc.stdout)
      .split('\n')
      .slice(1) // the "An asterisk (*) denotes…" header
      .map((line) => line.replace(/^\*/, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function runHelper(argv: readonly string[]): Promise<number> {
  const [verb, ...args] = argv;
  if (verb === undefined) {
    process.stderr.write('ws-helper: a verb is required\n');
    return 2;
  }

  const result = validate(verb, args, readLiveState());
  if (!result.ok) {
    // Refuse loudly and do nothing. A helper that "does its best" with an
    // argument it could not validate is the whole vulnerability.
    process.stderr.write(`ws-helper: refused — ${result.reason}\n`);
    return 2;
  }

  return exec(result.argv);
}

if (import.meta.main) {
  process.exit(await runHelper(process.argv.slice(2)));
}
