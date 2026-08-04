/**
 * One read of the machine's network configuration, shared by every rung.
 *
 * Rungs are Policy + Presentation over this snapshot plus their own probes.
 * Reading it once rather than per-rung keeps the picture internally consistent:
 * a route table read after a Wi-Fi roam and a resolver set read before it would
 * make wellspring report a disagreement the machine never actually had.
 *
 * Everything here is best-effort. A command that is missing, denied, or slow
 * yields empty data and a `false` availability flag — never a thrown error, and
 * never a silent substitution of "no data" for "nothing wrong".
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type CommandRunner, type Deadline, TOOL } from './exec';
import {
  type IpconfigSummary,
  type NetworkConnection,
  type NetworkService,
  type Route,
  type ScutilDns,
  type WgInterface,
  parseDnsServers,
  parseIpconfigSummary,
  parseNetstatRoutes,
  parseNetworkServiceOrder,
  parseScutilDns,
  parseScutilNcList,
  parseWgShow,
} from './parsers';

/** Local configuration reads are fast; this is a wedged-command bound. */
const READ_TIMEOUT_MS = 5000;

export interface SystemState {
  connections: NetworkConnection[];
  dns: ScutilDns;
  routes: Route[];
  services: NetworkService[];
  /** Service name → the resolvers configured on it. Empty means "use DHCP". */
  configuredDns: Map<string, string[]>;
  /** BSD device → its DHCP lease summary. */
  dhcp: Map<string, IpconfigSummary>;
  wg: WgInterface[];
  /**
   * Whether `wg(8)` ran at all. `wgAvailable` with an empty `wg` is the GUI
   * blind spot; `!wgAvailable` is simply no WireGuard CLI installed. The two
   * have different remediations, so they are not collapsed.
   */
  wgAvailable: boolean;
  /** Real interface (`utun5`) → the logical `wg-quick` name (`wg-local`). */
  wgNames: Map<string, string>;
}

/** Where `wg-quick` records which `utun` a named tunnel actually got. */
const WG_RUN_DIR = '/var/run/wireguard';

/**
 * I/O: read `wg-quick`'s name mapping.
 *
 * `wg show` reports the real device, because that is what the socket belongs
 * to. Without this mapping a tunnel is identified by a `utun` number that
 * changes with the order tunnels came up, so its finding key would differ run
 * to run — and stable keys are a requirement, not a preference.
 *
 * Absent directory, unreadable file, or no wg-quick tunnels at all: an empty
 * map. Never an error.
 */
export function readWgQuickNames(): Map<string, string> {
  const names = new Map<string, string>();
  try {
    for (const entry of readdirSync(WG_RUN_DIR)) {
      if (!entry.endsWith('.name')) continue;
      const real = readFileSync(join(WG_RUN_DIR, entry), 'utf-8').trim();
      if (real) names.set(real, entry.slice(0, -'.name'.length));
    }
  } catch {
    // No wg-quick tunnels up, or the directory is not readable. Both mean the
    // same thing here: nothing to map.
  }
  return names;
}

export async function readSystemState(
  run: CommandRunner,
  deadline: Deadline,
  readWgNames: () => Map<string, string> = readWgQuickNames,
): Promise<SystemState> {
  const read = (argv: readonly string[]) => run(argv, deadline.clamp(READ_TIMEOUT_MS));

  const [ncList, dnsOut, routesOut, serviceOrder, wgOut] = await Promise.all([
    read([TOOL.scutil, '--nc', 'list']),
    read([TOOL.scutil, '--dns']),
    read([TOOL.netstat, '-rn', '-f', 'inet']),
    read([TOOL.networksetup, '-listnetworkserviceorder']),
    read([TOOL.wg, 'show']),
  ]);

  const services = parseNetworkServiceOrder(serviceOrder.stdout);

  // Per-service reads have to come after the service list, but not after each
  // other.
  const configuredDns = new Map<string, string[]>();
  const dhcp = new Map<string, IpconfigSummary>();
  await Promise.all([
    ...services.map(async (service) => {
      const out = await read([TOOL.networksetup, '-getdnsservers', service.name]);
      configuredDns.set(service.name, parseDnsServers(out.stdout));
    }),
    ...services
      .filter((service) => service.device !== '')
      .map(async (service) => {
        const out = await read([TOOL.ipconfig, 'getsummary', service.device]);
        dhcp.set(service.device, parseIpconfigSummary(out.stdout));
      }),
  ]);

  return {
    connections: parseScutilNcList(ncList.stdout),
    dns: parseScutilDns(dnsOut.stdout),
    routes: parseNetstatRoutes(routesOut.stdout),
    services,
    configuredDns,
    dhcp,
    wg: parseWgShow(wgOut.stdout),
    wgAvailable: wgOut.code === 0,
    wgNames: readWgNames(),
  };
}
