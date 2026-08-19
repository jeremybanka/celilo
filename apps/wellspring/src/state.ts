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
import { HELPER_PATH, checkHelper, helperFacts } from './helper/guard';
import {
  type InterfaceState,
  type IpconfigSummary,
  type NetworkConnection,
  type NetworkService,
  type Route,
  type ScutilDns,
  type WgInterface,
  parseDnsServers,
  parseIfconfig,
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
   * Why `wg show` produced what it produced. Three outcomes that look identical
   * in the data (`wg` is empty) and have completely different remediations:
   *
   * - `ok` — `wg` ran and reported. An empty list then means the tunnels are
   *   GUI-managed and genuinely invisible to the CLI.
   * - `denied` — `wg` ran and was refused. `/var/run/wireguard/<iface>.sock` is
   *   `root:daemon 0600`, so an unprivileged run cannot read handshake age or
   *   counters **even for tunnels it manages itself**.
   * - `unavailable` — no `wg(8)` on the machine at all.
   *
   * Collapsing these is how a tool tells an operator to perform a migration
   * they have already completed.
   */
  wgAccess: 'ok' | 'denied' | 'unavailable';
  /** Real interface (`utun5`) → the logical `wg-quick` name (`wg-local`). */
  wgNames: Map<string, string>;
  /**
   * Logical names of the `wg-quick` tunnels that are currently up.
   *
   * Derived from the *filenames* in `/var/run/wireguard`, which are listable
   * even when their contents are not readable. So wellspring knows a tunnel
   * exists and what it is called while being unable to say anything about its
   * health — which is exactly the state that has to be reported as a blind
   * spot rather than as silence.
   */
  wgQuickTunnels: string[];
  /**
   * Tunnels that have a config and COULD be brought up, whether or not they
   * are. Read from the wg-quick config directories, which are world-readable
   * (the .conf files inside are not, and are never opened — only their names
   * matter here).
   */
  wgConfigured: string[];
  /**
   * `/etc/resolver/*` — the per-domain resolver overrides, as WRITTEN.
   *
   * Deliberately separate from `dns`, which is what macOS is ACTUALLY using.
   * A file here that does not appear there is the interesting case: the
   * operator configured something and it is not in effect.
   */
  etcResolver: EtcResolver[];
  /**
   * Whether the privileged helper is usable, and why not when it is not.
   *
   * Needed because "wg show was denied" has three different remediations
   * depending on it, and naming the wrong one sends the operator to do work
   * that changes nothing — a mistake this rung has already made once.
   */
  helperStatus: 'installed' | 'absent' | 'unsafe';
  /**
   * True when the helper was deliberately not consulted for `wg show`.
   *
   * The quick tier skips it so a per-minute tick does not invoke `sudo` sixty
   * times an hour. Recorded rather than inferred, because "denied and we chose
   * not to ask" and "denied and there is nothing to ask" have different
   * remediations, and this rung has already told an operator to install a
   * helper they had installed once.
   */
  wgHelperSkipped: boolean;
  /** BSD device → its live interface state, for every service that has one. */
  interfaces: Map<string, InterfaceState>;
}

/** Where `wg-quick` records which `utun` a named tunnel actually got. */
const WG_RUN_DIR = '/var/run/wireguard';

/** Where `wg-quick` looks for configs, in its own search order. */
const WG_CONFIG_DIRS = [
  '/etc/wireguard',
  '/usr/local/etc/wireguard',
  '/opt/homebrew/etc/wireguard',
];

/**
 * I/O — the tunnels that COULD be started.
 *
 * Only filenames are read; the configs themselves hold private keys and are
 * never opened. Never throws — an absent directory just means no configs.
 */
export function readConfiguredTunnels(): string[] {
  const names = new Set<string>();
  for (const dir of WG_CONFIG_DIRS) {
    try {
      for (const entry of readdirSync(dir)) {
        if (entry.endsWith('.conf')) names.add(entry.slice(0, -'.conf'.length));
      }
    } catch {
      // Not every machine has every config location.
    }
  }
  return [...names].sort();
}

/**
 * I/O: read `wg-quick`'s name mapping.
 *
 * `wg show` reports the real device, because that is what the socket belongs
 * to. Without this mapping a tunnel is identified by a `utun` number that
 * changes with the order tunnels came up, so its finding key would differ run
 * to run — and stable keys are a requirement, not a preference.
 *
 * The `.name` file's CONTENTS need root. Its filename does not, and neither
 * does the `<real>.sock` beside it — which is enough to pair them whenever the
 * pairing is unambiguous. See the note in the function.
 *
 * Absent directory, or no wg-quick tunnels at all: an empty map. Never an
 * error.
 */
export interface WgQuickRuntime {
  /** Real interface → logical name. Empty when the files cannot be read. */
  names: Map<string, string>;
  /** Logical names of tunnels that are up. Available even without privilege. */
  tunnels: string[];
}

export function readWgQuickNames(dir: string = WG_RUN_DIR): WgQuickRuntime {
  const names = new Map<string, string>();
  const tunnels: string[] = [];
  /** Real interfaces, from the socket FILENAMES — `utun4.sock` is `utun4`. */
  const sockets: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    // No wg-quick tunnels have ever been up on this boot.
    return { names, tunnels };
  }
  for (const entry of entries) {
    if (entry.endsWith('.sock')) {
      sockets.push(entry.slice(0, -'.sock'.length));
      continue;
    }
    if (!entry.endsWith('.name')) continue;
    const logical = entry.slice(0, -'.name'.length);
    tunnels.push(logical);
    try {
      // Readable only as root — the LIST above still tells us the tunnel is up.
      const real = readFileSync(join(dir, entry), 'utf-8').trim();
      if (real) names.set(real, logical);
    } catch {
      // Known and expected unprivileged. Not an error, and not health.
    }
  }

  // The mapping the DIRECTORY LISTING already proves.
  //
  // wg-quick writes two files per tunnel: `<logical>.name` holding the real
  // interface, and `<real>.sock`. The `.name` file is `0400 root:daemon`, so
  // unprivileged the CONTENTS are unreadable — but both FILENAMES are listable,
  // and when exactly one of each is unpaired there is only one pairing they can
  // have.
  //
  // Without this the mapping is empty on every unprivileged run, and the
  // consequence is not cosmetic: the handshake read through the helper gets
  // keyed to `utun4` while the tunnel the operator knows as `wg-local` is
  // reported as never inspected. A machine that was routing DNS and ssh over
  // that tunnel showed "Cannot verify that the wg-quick tunnel wg-local is
  // passing traffic" permanently, in the same report as its own fresh
  // handshake.
  //
  // ponytail: the unambiguous case only. Two unreadable tunnels at once stay
  // unmapped — a guess between them could attribute one tunnel's health to the
  // other, which is the exact failure the positional fallback in `overlay.ts`
  // was deleted for.
  const unpairedNames = tunnels.filter((logical) => ![...names.values()].includes(logical));
  const unpairedSockets = sockets.filter((real) => !names.has(real));
  if (unpairedNames.length === 1 && unpairedSockets.length === 1) {
    names.set(unpairedSockets[0] as string, unpairedNames[0] as string);
  }

  return { names, tunnels };
}

/** I/O — the real helper check. Injectable so tests do not read the machine. */
export function defaultHelperStatus(): SystemState['helperStatus'] {
  const guard = checkHelper(helperFacts());
  if (guard.ok) return 'installed';
  return guard.reason.includes('not installed') ? 'absent' : 'unsafe';
}

/**
 * Where macOS looks for per-domain resolver overrides. `man 5 resolver`.
 *
 * Each FILE is named after a domain and names the resolver for that domain and
 * its subdomains. It is the static, zero-cost way to get split-horizon
 * resolution — no monitor, no `networksetup`, nothing re-applied on a timer.
 */
export const ETC_RESOLVER_DIR = '/etc/resolver';

export interface EtcResolver {
  /** The FILENAME, which is the domain the file scopes. */
  domain: string;
  /** `nameserver` lines, in file order. */
  nameservers: string[];
  /**
   * Listable but not readable.
   *
   * Kept distinct from "no nameservers": one means we could not look, the
   * other means we looked and the file declares none. Reporting the first as
   * the second would accuse a working override of being broken.
   */
  unreadable: boolean;
}

/**
 * PURE — the nameservers a resolver file declares.
 *
 * The format is one directive per line. Only `nameserver` matters here;
 * `port`, `timeout` and `search_order` are read by macOS and ignored by us.
 * Comments start with `#`.
 */
export function parseResolverFile(contents: string): string[] {
  const nameservers: string[] = [];
  for (const line of contents.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const [key, value] = trimmed.split(/\s+/, 2);
    if (key === 'nameserver' && value) nameservers.push(value);
  }
  return nameservers;
}

/** I/O — read the per-domain resolver overrides. Absent directory: empty. */
export function readEtcResolverDir(dir: string = ETC_RESOLVER_DIR): EtcResolver[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    // The overwhelmingly common case: no overrides have ever been configured.
    return [];
  }
  return entries.sort().map((domain) => {
    try {
      return {
        domain,
        nameservers: parseResolverFile(readFileSync(join(dir, domain), 'utf-8')),
        unreadable: false,
      };
    } catch {
      return { domain, nameservers: [], unreadable: true };
    }
  });
}

/**
 * The seams `readSystemState` allows a caller to replace.
 *
 * An options object rather than trailing positionals: there are five of them,
 * and the sole production call site had already degenerated to
 * `readSystemState(run, deadline, undefined, undefined, undefined, !quick)`,
 * where the meaning of the last argument is unrecoverable without opening this
 * file (Rule 10.2).
 */
export interface StateSeams {
  readWgNames?: () => WgQuickRuntime;
  /**
   * Injected for the same reason as the wg names: a test whose result depends
   * on whether the helper happens to be installed on the machine running it is
   * not a test of anything. Two of them started passing/failing by accident the
   * moment the helper landed on the operator's box.
   */
  checkTheHelper?: () => SystemState['helperStatus'];
  listConfigured?: () => string[];
  readEtcResolver?: () => EtcResolver[];
  /** False on the quick tier: no `sudo`, at the cost of the handshake. */
  useHelper?: boolean;
}

export async function readSystemState(
  run: CommandRunner,
  deadline: Deadline,
  seams: StateSeams = {},
): Promise<SystemState> {
  const {
    readWgNames = readWgQuickNames,
    checkTheHelper = defaultHelperStatus,
    listConfigured = readConfiguredTunnels,
    readEtcResolver = readEtcResolverDir,
    useHelper = true,
  } = seams;
  const read = (argv: readonly string[]) => run(argv, deadline.clamp(READ_TIMEOUT_MS));

  const [ncList, dnsOut, routesOut, serviceOrder, wgDirect] = await Promise.all([
    read([TOOL.scutil, '--nc', 'list']),
    read([TOOL.scutil, '--dns']),
    read([TOOL.netstat, '-rn', '-f', 'inet']),
    read([TOOL.networksetup, '-listnetworkserviceorder']),
    read([TOOL.wg, 'show']),
  ]);

  const services = parseNetworkServiceOrder(serviceOrder.stdout);
  const wgQuick = readWgNames();

  // `wg show` needs root: its control socket is root:daemon 0600. When it is
  // refused, retry through the privileged helper — this is the entire point of
  // the §8 `wg-show` verb, and without this the verb existed and nothing called
  // it, so installing the helper changed nothing an operator could see.
  //
  // `sudo -n` (non-interactive) is not optional: the sudoers entry is NOPASSWD,
  // so it succeeds silently when installed and fails IMMEDIATELY when not. A
  // plain `sudo` would sit on a password prompt inside a diagnostic, which is
  // the one place a blocking prompt is least acceptable.
  const helperStatus = checkTheHelper();

  let wg = wgDirect;
  const wouldUseHelper = wgAccessFrom(wgDirect) === 'denied' && helperStatus === 'installed';
  if (wouldUseHelper && useHelper) {
    const viaHelper = await read(['sudo', '-n', HELPER_PATH, 'wg-show']);
    if (viaHelper.code === 0) wg = viaHelper;
  }

  // Per-service reads have to come after the service list, but not after each
  // other.
  const configuredDns = new Map<string, string[]>();
  const dhcp = new Map<string, IpconfigSummary>();
  const interfaces = new Map<string, InterfaceState>();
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
    ...services
      .filter((service) => service.device !== '')
      .map(async (service) => {
        const out = await read([TOOL.ifconfig, service.device]);
        const iface = parseIfconfig(out.stdout);
        if (iface) interfaces.set(service.device, iface);
      }),
    // Internet Sharing's bridge is not a network service, so it is looked up
    // by name rather than discovered. Its presence is the hotspot signal.
    (async () => {
      const out = await read([TOOL.ifconfig, 'bridge100']);
      const iface = out.code === 0 ? parseIfconfig(out.stdout) : null;
      if (iface) interfaces.set('bridge100', iface);
    })(),
  ]);

  return {
    connections: parseScutilNcList(ncList.stdout),
    dns: parseScutilDns(dnsOut.stdout),
    routes: parseNetstatRoutes(routesOut.stdout),
    services,
    configuredDns,
    dhcp,
    wg: parseWgShow(wg.stdout),
    wgAccess: wgAccessFrom(wg),
    helperStatus,
    wgHelperSkipped: wouldUseHelper && !useHelper,
    wgNames: wgQuick.names,
    wgQuickTunnels: wgQuick.tunnels,
    wgConfigured: listConfigured(),
    etcResolver: readEtcResolver(),
    interfaces,
  };
}

/**
 * PURE — classify what `wg show` actually did.
 *
 * A permission refusal is reported by `wg(8)` on stderr ("Unable to access
 * interface utun4: Permission denied") with a non-zero exit, which is otherwise
 * indistinguishable from the binary being absent.
 */
export function wgAccessFrom(result: {
  code: number;
  stderr: string;
}): SystemState['wgAccess'] {
  if (result.code === 0) return 'ok';
  if (/permission denied|operation not permitted/i.test(result.stderr)) return 'denied';
  return 'unavailable';
}
