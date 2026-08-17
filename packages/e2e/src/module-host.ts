/**
 * Reach a module's deployed host without knowing how it came to exist.
 *
 * A suite that says `net.exec('caddy', …)` is not naming a host — it is naming a
 * COMPOSE SERVICE, which only exists because the test declared a machine in the
 * topology. The moment the same module is placed on a container service, celilo
 * provisions the host itself, there is no compose service by that name, and the
 * call fails in a way that looks like the module broke.
 *
 * That coupling is the single thing standing between the suite and the
 * conversions in celilo#815: every candidate suite execs on its module's host by
 * compose-service name. `execOnModuleHost` asks celilo where the module actually
 * landed and reaches it accordingly, so a suite stops caring which path placed
 * it — which is what lets the SAME suite cover both.
 */

/** Where a module's host lives, as celilo reports it. */
export interface ModuleHost {
  hostname: string;
  /** Present only for a guest celilo provisioned; absent for a pool machine. */
  vmid?: number;
  /**
   * The docker container to exec into, and how to reach it.
   *
   * `compose` for a machine the topology declared — it is a service in the
   * project. `plain` for a guest the simulator created, which is a real
   * container but NOT part of the compose project, so `docker compose exec`
   * cannot see it.
   */
  container: string;
  reach: 'compose' | 'plain';
}

/**
 * Parse `celilo module status <id>`'s placement section.
 *
 * The two shapes come from `formatPlacementLine`:
 *   `<hostname> — machine (zone X)`                  ← machine pool
 *   `<hostname> (vmid N) → <node> (zone X)`          ← container service
 *
 * Returns null when no placement line is present, which is a real state — the
 * module is imported but not deployed — and is worth distinguishing from a parse
 * failure, because "not deployed yet" and "I could not read the output" call for
 * different reactions from a test.
 */
export function parseModuleHost(statusOutput: string): ModuleHost | null {
  // Strip clack's `│  ` gutter and any ANSI before matching; CLI output carries
  // both, and a raw match silently finds nothing.
  const lines = statusOutput
    .split('\n')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI is the point
    .map((line) => line.replace(/\x1b\[[0-9;]*m/g, '').replace(/^[\s│|]+/, ''));

  for (const line of lines) {
    const container = /^(\S+)\s+\(vmid\s+(\d+)\)\s+→/.exec(line);
    if (container?.[1] && container[2]) {
      const vmid = Number(container[2]);
      return {
        hostname: container[1],
        vmid,
        container: `celilo-e2e-lxc-${vmid}`,
        reach: 'plain',
      };
    }

    const machine = /^(\S+)\s+—\s+machine\s+\(/.exec(line);
    if (machine?.[1]) {
      return { hostname: machine[1], container: machine[1], reach: 'compose' };
    }
  }

  return null;
}
