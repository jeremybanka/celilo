/**
 * Parsers for the macOS commands wellspring reads state from.
 *
 * These are the tool's largest correctness surface. Every one of them is pure,
 * takes the command's stdout as a string, and is tested against output captured
 * from a real machine (`test-fixtures/`). They are pure precisely so that being
 * wrong is cheap to detect: a parser that silently returns `[]` produces a tool
 * that confidently reports a healthy network it never looked at.
 *
 * None of them throw on unfamiliar input. macOS changes these formats between
 * releases; a line we do not recognise is skipped, and the *absence* of data is
 * reported as absence by the rung above rather than as health.
 */

// ---------------------------------------------------------------------------
// scutil --nc list
// ---------------------------------------------------------------------------

export type ConnectionState =
  | 'Connected'
  | 'Disconnected'
  | 'Connecting'
  | 'Disconnecting'
  | string;

export interface NetworkConnection {
  /** `*` in the listing — the service is enabled in the current set. */
  enabled: boolean;
  state: ConnectionState;
  id: string;
  /** e.g. `VPN (com.wireguard.macos)` — the managing extension. */
  type: string;
  /** The display name, which is also the `networksetup` service name. */
  name: string;
}

/** True for a connection whose type says it is managed by a GUI app. */
export function isAppManaged(connection: NetworkConnection): boolean {
  return /\(\s*[a-z]+(\.[a-z0-9-]+)+\s*\)/i.test(connection.type);
}

/**
 * PURE — `scutil --nc list`.
 *
 * ```
 * Available network connection services in the current set (*=enabled):
 * * (Connected)      5464D520-… VPN (com.wireguard.macos) "overlay-local"  [VPN:…]
 * ```
 */
export function parseScutilNcList(stdout: string): NetworkConnection[] {
  const line = /^\s*(\*|-)?\s*\(([^)]*)\)\s+([0-9A-Fa-f-]{36})\s+(.*?)\s+"([^"]*)"/;
  const out: NetworkConnection[] = [];
  for (const raw of stdout.split('\n')) {
    const m = line.exec(raw);
    if (!m) continue;
    out.push({
      enabled: m[1] === '*',
      state: (m[2] ?? '').trim(),
      id: m[3] ?? '',
      type: (m[4] ?? '').trim(),
      name: m[5] ?? '',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// scutil --dns
// ---------------------------------------------------------------------------

export interface Resolver {
  /** 1-based index as printed. Position within its own section. */
  index: number;
  nameservers: string[];
  /** `domain :` — the single domain this resolver is scoped to, if any. */
  domain?: string;
  /** `search domain[n] :` — additional scoping domains. */
  searchDomains: string[];
  ifIndex?: number;
  ifName?: string;
  flags: string[];
  /**
   * Lower wins — the number that decides who actually answers.
   *
   * Optional because macOS omits it for the primary resolver, and a defaulted
   * value rendered as evidence is a fabricated observation. Absent sorts first
   * and is reported as absent.
   */
  order?: number;
  options?: string;
  timeoutSec?: number;
}

export interface ScutilDns {
  /** The default resolver set, in the order macOS will consult it. */
  resolvers: Resolver[];
  /** The "(for scoped queries)" section — per-interface resolvers. */
  scoped: Resolver[];
}

/** True for a resolver macOS uses for multicast DNS rather than unicast. */
export function isMulticast(resolver: Resolver): boolean {
  return resolver.options === 'mdns';
}

/**
 * PURE — `scutil --dns`.
 *
 * Precedence is the whole game: `order` decides which resolver actually
 * answers a query, and an overlay's supplemental resolver routinely outranks
 * the host's own configured one without anything in the host's configuration
 * saying so.
 */
export function parseScutilDns(stdout: string): ScutilDns {
  const resolvers: Resolver[] = [];
  const scoped: Resolver[] = [];
  let bucket = resolvers;
  let current: Resolver | null = null;

  const commit = (): void => {
    if (current) bucket.push(current);
    current = null;
  };

  for (const raw of stdout.split('\n')) {
    const trimmed = raw.trim();

    if (/^DNS configuration \(for scoped queries\)/.test(trimmed)) {
      commit();
      bucket = scoped;
      continue;
    }

    const header = /^resolver #(\d+)$/.exec(trimmed);
    if (header) {
      commit();
      current = { index: Number(header[1]), nameservers: [], searchDomains: [], flags: [] };
      continue;
    }
    if (!current) continue;

    // Keys can carry a space and a bracketed index — `search domain[0]`,
    // `nameserver[1]` — so the key pattern has to allow both. A tighter
    // `[a-z_]+` silently drops every `search domain` line, which is precisely
    // the data that says which domains an overlay resolver has claimed.
    const kv = /^([a-z_ ]+?)(?:\[(\d+)\])?\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const key = (kv[1] ?? '').trim();
    const value = (kv[3] ?? '').trim();

    switch (key) {
      case 'nameserver':
        current.nameservers.push(value);
        break;
      case 'search domain':
        current.searchDomains.push(value);
        break;
      case 'domain':
        current.domain = value;
        break;
      case 'if_index': {
        const m = /^(\d+)(?:\s*\(([^)]*)\))?/.exec(value);
        if (m) {
          current.ifIndex = Number(m[1]);
          current.ifName = m[2];
        }
        break;
      }
      case 'flags':
        current.flags = value
          .split(',')
          .map((f) => f.trim())
          .filter(Boolean);
        break;
      case 'order':
        current.order = Number(value);
        break;
      case 'options':
        current.options = value;
        break;
      case 'timeout':
        current.timeoutSec = Number(value);
        break;
      default:
        break;
    }
  }
  commit();
  return { resolvers, scoped };
}

/**
 * PURE — every domain a resolver is scoped to, from either spelling macOS uses
 * (`domain :` and `search domain[n] :`). An empty result means the resolver is
 * not domain-scoped, i.e. it is a candidate to answer *everything* at its
 * order — which is a stronger claim than a scoped resolver, not a weaker one.
 */
export function scopingDomains(resolver: Resolver): string[] {
  const all = [...(resolver.domain ? [resolver.domain] : []), ...resolver.searchDomains];
  return [...new Set(all)];
}

// ---------------------------------------------------------------------------
// ipconfig getsummary <iface>
// ---------------------------------------------------------------------------

export interface IpconfigSummary {
  /** `domain_name_server (ip_mult): {…}` from the DHCP ACK. The offer. */
  dhcpNameservers: string[];
  /** `router (ip_mult): {…}` from the DHCP ACK. */
  dhcpRouters: string[];
  /** `State : BOUND` — the lease state. */
  leaseState?: string;
  ssid?: string;
  bssid?: string;
}

/**
 * PURE — `ipconfig getsummary <iface>`.
 *
 * This is where the DHCP *offer* lives, and the diff between it and
 * `networksetup -getdnsservers` is the single highest-value check in the tool.
 * It needs no prior observation and no sudo, which is exactly why it can catch
 * an override whose origin has been forgotten.
 */
export function parseIpconfigSummary(stdout: string): IpconfigSummary {
  const list = (key: string): string[] => {
    const m = new RegExp(`${key}\\s*\\(ip(?:_mult)?\\):\\s*(?:\\{([^}]*)\\}|([^\\n]*))`).exec(
      stdout,
    );
    const body = m?.[1] ?? m?.[2] ?? '';
    return body
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  };
  const scalar = (key: string): string | undefined =>
    new RegExp(`^\\s*${key}\\s*:\\s*(.+?)\\s*$`, 'm').exec(stdout)?.[1];

  const ssid = scalar('SSID');
  const bssid = scalar('BSSID');
  return {
    dhcpNameservers: list('domain_name_server'),
    dhcpRouters: list('router'),
    leaseState: scalar('State'),
    // The OS itself prints `<redacted>` for BSSID without location permission.
    ssid: ssid === '<redacted>' ? undefined : ssid,
    bssid: bssid === '<redacted>' ? undefined : bssid,
  };
}

// ---------------------------------------------------------------------------
// netstat -rn
// ---------------------------------------------------------------------------

export interface Route {
  destination: string;
  gateway: string;
  flags: string;
  netif: string;
}

/** True for an interface an overlay creates rather than one the host has. */
export function isTunnelInterface(netif: string): boolean {
  return /^(utun|ipsec|ppp|gif|tun|tap)\d*$/.test(netif);
}

/**
 * PURE — `netstat -rn` (Internet / IPv4 section).
 *
 * The route table states what a tunnel *claims* to carry. It is always
 * available and it is never, on its own, evidence that traffic moves.
 */
export function parseNetstatRoutes(stdout: string): Route[] {
  const out: Route[] = [];
  let inInternet = false;
  for (const raw of stdout.split('\n')) {
    const line = raw.trimEnd();
    if (/^Internet:\s*$/.test(line)) {
      inInternet = true;
      continue;
    }
    if (/^Internet6:\s*$/.test(line) || /^Routing tables\s*$/.test(line)) {
      inInternet = false;
      continue;
    }
    if (!inInternet) continue;
    if (/^Destination\s+Gateway/.test(line) || line.trim() === '') continue;

    const cols = line.trim().split(/\s+/);
    const [destination, gateway, flags, netif] = cols;
    if (!destination || !gateway || !flags || !netif) continue;
    out.push({ destination, gateway, flags, netif });
  }
  return out;
}

/** The default route not owned by a tunnel — the physical path underneath. */
export function physicalDefaultRoute(routes: Route[]): Route | undefined {
  return routes.find((r) => r.destination === 'default' && !isTunnelInterface(r.netif));
}

/** Default routes a tunnel has installed — a full-tunnel claim. */
export function tunnelDefaultRoutes(routes: Route[]): Route[] {
  return routes.filter((r) => r.destination === 'default' && isTunnelInterface(r.netif));
}

// ---------------------------------------------------------------------------
// wg show
// ---------------------------------------------------------------------------

export interface WgPeer {
  publicKey: string;
  endpoint?: string;
  allowedIps: string[];
  /** Seconds since the last handshake, or undefined if there has never been one. */
  latestHandshakeSec?: number;
  transferRx?: string;
  transferTx?: string;
}

export interface WgInterface {
  name: string;
  listenPort?: number;
  peers: WgPeer[];
}

const DURATION_UNITS: Record<string, number> = {
  second: 1,
  seconds: 1,
  minute: 60,
  minutes: 60,
  hour: 3600,
  hours: 3600,
  day: 86400,
  days: 86400,
};

/** PURE — `2 minutes, 3 seconds ago` → 123. Returns undefined if unparseable. */
export function parseHandshakeAge(text: string): number | undefined {
  let total = 0;
  let matched = false;
  for (const m of text.matchAll(/(\d+)\s+(second|minute|hour|day)s?/g)) {
    const unit = DURATION_UNITS[m[2] ?? ''];
    if (unit === undefined) continue;
    total += Number(m[1]) * unit;
    matched = true;
  }
  return matched ? total : undefined;
}

/**
 * PURE — `wg show`.
 *
 * On this platform `wg show` returns EMPTY with exit 0 for tunnels created by
 * the WireGuard macOS app: those are `com.wireguard.macos` Network Extension
 * configurations with no `/etc/wireguard` presence, so the CLI cannot see them.
 * Empty output therefore parses to `[]`, and the overlay rung reports the
 * missing handshake and counters as a blind spot rather than as health.
 */
export function parseWgShow(stdout: string): WgInterface[] {
  const interfaces: WgInterface[] = [];
  let iface: WgInterface | null = null;
  let peer: WgPeer | null = null;

  for (const raw of stdout.split('\n')) {
    const trimmed = raw.trim();
    if (trimmed === '') continue;

    const kv = /^([a-z ]+):\s*(.*)$/i.exec(trimmed);
    if (!kv) continue;
    const key = (kv[1] ?? '').trim().toLowerCase();
    const value = (kv[2] ?? '').trim();

    switch (key) {
      case 'interface':
        iface = { name: value, peers: [] };
        peer = null;
        interfaces.push(iface);
        break;
      case 'peer':
        peer = { publicKey: value, allowedIps: [] };
        iface?.peers.push(peer);
        break;
      case 'listening port':
        if (iface) iface.listenPort = Number(value);
        break;
      case 'endpoint':
        if (peer) peer.endpoint = value;
        break;
      case 'allowed ips':
        if (peer)
          peer.allowedIps = value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        break;
      case 'latest handshake':
        if (peer) peer.latestHandshakeSec = parseHandshakeAge(value);
        break;
      case 'transfer': {
        const m = /^(.*?)\s+received,\s*(.*?)\s+sent$/.exec(value);
        if (peer && m) {
          peer.transferRx = m[1];
          peer.transferTx = m[2];
        }
        break;
      }
      default:
        break;
    }
  }
  return interfaces;
}

// ---------------------------------------------------------------------------
// networksetup
// ---------------------------------------------------------------------------

export interface NetworkService {
  name: string;
  /** The BSD device, e.g. `en0`. Empty for extension-managed VPN services. */
  device: string;
  hardwarePort: string;
  enabled: boolean;
}

/**
 * PURE — `networksetup -listnetworkserviceorder`.
 *
 * Gives the service-name → BSD-device mapping, which is what lets a configured
 * resolver (addressed by service name) be reconciled against a DHCP offer
 * (addressed by interface).
 */
export function parseNetworkServiceOrder(stdout: string): NetworkService[] {
  const out: NetworkService[] = [];
  const lines = stdout.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const head = /^\((\*?)\d+\)\s*(.+?)\s*$/.exec(lines[i] ?? '');
    if (!head) continue;
    const detail = /^\(Hardware Port:\s*(.*?),\s*Device:\s*(.*?)\s*\)\s*$/.exec(lines[i + 1] ?? '');
    out.push({
      name: head[2] ?? '',
      enabled: head[1] !== '*',
      hardwarePort: detail?.[1] ?? '',
      device: detail?.[2] ?? '',
    });
  }
  return out;
}

/**
 * PURE — `networksetup -getdnsservers <service>`.
 *
 * Prints one address per line, or the sentence "There aren't any DNS Servers
 * set on <service>." when the service defers to DHCP. Empty means "no
 * override", which is the *absence* of a divergence, not a divergence.
 */
export function parseDnsServers(stdout: string): string[] {
  const lines = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.some((l) => /aren't any DNS Servers/i.test(l))) return [];
  return lines.filter((l) => /^[0-9a-fA-F.:]+$/.test(l));
}

// ---------------------------------------------------------------------------
// ifconfig / arp / socketfilterfw
// ---------------------------------------------------------------------------

export interface InterfaceState {
  name: string;
  /** `status: active` — the link is up and carrying. */
  active: boolean;
  /** UP and RUNNING in the flags word. */
  up: boolean;
  macAddress?: string;
  /** IPv4 addresses assigned to the interface. */
  addresses: string[];
  mtu?: number;
}

/**
 * True for a link-local address macOS assigns itself when DHCP fails.
 *
 * This is the single clearest "your network handed you nothing" signal on the
 * platform, and it is trivially detectable — 169.254.0.0/16, RFC 3927.
 */
export function isSelfAssigned(address: string): boolean {
  return address.startsWith('169.254.');
}

/** PURE — `ifconfig <iface>` for one interface. */
export function parseIfconfig(stdout: string): InterfaceState | null {
  const header = /^([a-z0-9]+):\s*flags=\d+<([^>]*)>(?:.*\bmtu\s+(\d+))?/m.exec(stdout);
  if (!header) return null;
  const flags = (header[2] ?? '').split(',');
  const addresses: string[] = [];
  for (const m of stdout.matchAll(/^\s*inet\s+(\d+\.\d+\.\d+\.\d+)/gm)) {
    if (m[1]) addresses.push(m[1]);
  }
  const mtu = header[3];
  return {
    name: header[1] ?? '',
    active: /^\s*status:\s*active\s*$/m.test(stdout),
    up: flags.includes('UP') && flags.includes('RUNNING'),
    macAddress: /^\s*ether\s+([0-9a-f:]+)/m.exec(stdout)?.[1],
    addresses,
    mtu: mtu === undefined ? undefined : Number(mtu),
  };
}

/**
 * PURE — `arp -n <address>`.
 *
 * Returns the hardware address, or null when the entry is `(incomplete)`. An
 * incomplete entry means the host never answered at layer 2 — which is a
 * different fault from "the gateway is the wrong address", and worth keeping
 * distinct.
 */
export function parseArp(stdout: string): string | null {
  const m = /\bat\s+([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})\b/i.exec(stdout);
  return m?.[1] ?? null;
}

/** PURE — `socketfilterfw --getglobalstate`. Null when it could not be read. */
export function parseFirewallState(stdout: string): boolean | null {
  if (/State\s*=\s*1/.test(stdout) || /Firewall is enabled/i.test(stdout)) return true;
  if (/State\s*=\s*0/.test(stdout) || /Firewall is disabled/i.test(stdout)) return false;
  return null;
}
