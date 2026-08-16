/**
 * Pure config rendering and host-command construction for the wireguard module.
 *
 * Two properties shape everything here:
 *
 * 1. **The private key never transits celilo.** It is generated on the host and
 *    lives only in `/etc/wireguard/<iface>.key`. What celilo renders and pushes
 *    is the config BODY — addressing and peers — with no `[Interface]` header
 *    and no key. The host splices the two together. A future key-distribution
 *    UI therefore has no leak to undo.
 *
 * 2. **Adoption must not sever the tunnel.** The module takes over a running
 *    tunnel that is also the operator's recovery path, and may be the channel
 *    the change is applied over. So: an existing key is adopted, never
 *    regenerated; existing peers are IMPORTED on the first deploy; and changes
 *    reach a live interface via `wg syncconf`, which does not tear the
 *    interface down and does not drop established sessions.
 *
 * 3. **Adoption ENDS.** Importing is a one-time transition, not a standing
 *    behaviour. Once the running peers are in celilo's record the render is
 *    CLOSED-WORLD: what celilo holds is what the interface gets, and a `[Peer]`
 *    block on the box that celilo does not account for is drift to report, not
 *    state to carry forward. See `planPeers`, and celilo#765 for what the
 *    open-world version cost.
 */

/** One VPN peer, modelled as a RECORD rather than rendered config prose. */
export interface WireguardPeer {
  /** Human label — becomes a comment, and how an operator identifies the peer. */
  name: string;
  /** The peer's PUBLIC key. Private keys are never celilo's to hold. */
  public_key: string;
  /** Addresses routed to this peer, e.g. `10.255.255.2/32`. */
  allowed_ips: string;
  /** Disabled peers stay in config but are not rendered — revocation without deletion. */
  enabled?: boolean;
  /**
   * Seconds between keepalives. Load-bearing for a peer behind NAT, and part of
   * the running state an adoption must reproduce: dropping it silently changes
   * how an existing client holds its tunnel open.
   */
  persistent_keepalive?: number;
  /**
   * ISO 8601, set when a peer arrives through the `control_plane_vpn`
   * capability rather than an operator's hand. Absent on a declared or adopted
   * peer, which is the honest answer — celilo does not know when someone typed
   * a line into config, and inventing a time would read as though it did.
   *
   * Whoever holds this device has had reach into every managed zone since then,
   * which is the reason it is worth recording at all.
   */
  registered_at?: string;
}

export interface WireguardTunnelConfig {
  /** The managed interface, declared EXPLICITLY — never inferred. */
  interface: string;
  listen_port: number;
  /** VPN client subnet CIDR — the network that gets zone reach. */
  client_subnet: string;
  /** The server's own address on the tunnel. Defaults to the subnet's `.1`. */
  server_address?: string;
  peers?: WireguardPeer[];
  /**
   * `PostUp` / `PostDown` lines to carry, verbatim.
   *
   * A hand-built tunnel typically has some (`sysctl -w net.ipv4.ip_forward=1`,
   * interface-scoped FORWARD accepts), and adoption must reproduce the running
   * config rather than quietly shedding them. Narrowing them — dropping the
   * interface-scoped iptables lines once the rendered ruleset grants the same
   * reach by subnet — is a deliberate later config change, not a side effect of
   * celilo taking ownership.
   */
  post_up?: string[];
  post_down?: string[];
}

/** Rendered unconditionally — see `renderTunnelBody`. */
export const IP_FORWARD_POSTUP = 'sysctl -w net.ipv4.ip_forward=1';

export function confPath(iface: string): string {
  return `/etc/wireguard/${iface}.conf`;
}

export function keyPath(iface: string): string {
  return `/etc/wireguard/${iface}.key`;
}

/** Where celilo's rendered body lands before the host splices the key in. */
export function bodyPath(iface: string): string {
  return `/etc/wireguard/${iface}.celilo-body`;
}

/**
 * The server's tunnel address: the subnet's first host, keeping the prefix so
 * the interface route covers the whole client range. `10.255.255.0/24` →
 * `10.255.255.1/24`.
 */
export function deriveServerAddress(clientSubnet: string): string {
  const [network, prefix] = clientSubnet.split('/');
  const octets = network.split('.');
  if (octets.length !== 4 || !prefix) {
    throw new Error(`client_subnet is not a CIDR: ${clientSubnet}`);
  }
  const last = Number(octets[3]);
  if (!Number.isInteger(last)) {
    throw new Error(`client_subnet is not a CIDR: ${clientSubnet}`);
  }
  return `${octets[0]}.${octets[1]}.${octets[2]}.${last + 1}/${prefix}`;
}

/**
 * Render the config BODY — everything except the `[Interface]` header and the
 * private key, which the host supplies. Deterministic, so an unchanged config
 * renders unchanged bytes and the host-side apply is a no-op.
 */
export function renderTunnelBody(config: WireguardTunnelConfig): string {
  const lines = [
    '# Managed by celilo — module `wireguard`. DO NOT EDIT BY HAND:',
    '# the next deploy overwrites this file. Peers are module config.',
    `Address = ${config.server_address ?? deriveServerAddress(config.client_subnet)}`,
    `ListenPort = ${config.listen_port}`,
  ];

  // Always first, never config: a VPN gateway that does not forward is a tunnel
  // that comes up cleanly and routes nothing — the silent-success failure this
  // whole change exists to eliminate. Not left to `post_up` because a config
  // value can be forgotten, and the symptom (reach rules present, packets
  // dropped) points nowhere near the cause.
  lines.push(`PostUp = ${IP_FORWARD_POSTUP}`);
  for (const line of config.post_up ?? []) lines.push(`PostUp = ${line}`);
  for (const line of config.post_down ?? []) lines.push(`PostDown = ${line}`);

  for (const peer of config.peers ?? []) {
    if (peer.enabled === false) continue;
    lines.push('', '[Peer]', `# ${peer.name}`, `PublicKey = ${peer.public_key}`);
    lines.push(`AllowedIPs = ${peer.allowed_ips}`);
    if (peer.persistent_keepalive !== undefined) {
      lines.push(`PersistentKeepalive = ${peer.persistent_keepalive}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Peer public keys present in a rendered/live wireguard config.
 *
 * Deliberately NOT `parsePeerBlocks(...).map(...)`: this one also runs over
 * massaged `wg show` output, which has no `[Peer]` headers at all. Keeping it a
 * flat scan over `PublicKey =` lines is what lets it read both shapes.
 */
export function parsePeerPublicKeys(confText: string): string[] {
  return [...confText.matchAll(/^\s*PublicKey\s*=\s*(\S+)/gm)].map((m) => m[1]);
}

/**
 * The `[Peer]` blocks of a wireguard CONFIG FILE, as records.
 *
 * Import-on-adopt needs whole peers, not just their keys: a peer imported
 * without its `AllowedIPs` renders back with no route, so the client stays
 * "connected" and reaches nothing. The name comes from the `# comment` celilo
 * itself writes, falling back to the key's first characters for a peer someone
 * added by hand.
 */
export function parsePeerBlocks(confText: string): WireguardPeer[] {
  const peers: WireguardPeer[] = [];
  // `slice(1)`: everything before the first `[Peer]` is the interface section.
  for (const block of confText.split(/^\s*\[Peer\]\s*$/m).slice(1)) {
    // Another section header ends the peer — a conf may hold `[Interface]`
    // blocks for interfaces this module does not manage.
    const body = block.split(/^\s*\[(?!Peer\])/m)[0];
    const publicKey = /^\s*PublicKey\s*=\s*(\S+)/m.exec(body)?.[1];
    const allowedIps = /^\s*AllowedIPs\s*=\s*(.+)$/m.exec(body)?.[1]?.trim();
    // A block with no key is not a peer wireguard would load either — skipping
    // it keeps a malformed conf from becoming a malformed import.
    if (!publicKey || !allowedIps) continue;
    const keepalive = /^\s*PersistentKeepalive\s*=\s*(\d+)/m.exec(body)?.[1];
    const peer: WireguardPeer = {
      name: /^\s*#\s*(.+)$/m.exec(body)?.[1]?.trim() || publicKey.slice(0, 8),
      public_key: publicKey,
      allowed_ips: allowedIps,
    };
    if (keepalive !== undefined) peer.persistent_keepalive = Number(keepalive);
    peers.push(peer);
  }
  return peers;
}

/** Reads the running config so its peers can be imported and compared. */
export function buildReadPeersCommand(iface: string): string {
  return `cat ${confPath(iface)} 2>/dev/null || true`;
}

/**
 * A peer declaration as stored in module config: a list, or ABSENT.
 *
 * Absent and empty are DIFFERENT answers here, and conflating them is celilo#765:
 * `[]` meant both "I have said nothing" and "I want zero peers", the module read
 * every `[]` as the first, and so the last peer could not be revoked. Absent is
 * `undefined`; a declared empty list stays an empty list.
 *
 * Same shape as `parseInterfaceBaseline` (`apps/celilo/src/hooks/capability-loader.ts`)
 * but the OPPOSITE collapse — a firewall with zero interfaces cannot exist, so
 * there an empty list can only be an unwritten value. A VPN with zero peers is
 * an ordinary, reachable state, so here the empty list is real and load-bearing.
 */
export type DeclaredPeers = WireguardPeer[] | undefined;

export function parseDeclaredPeers(raw: unknown): DeclaredPeers {
  return Array.isArray(raw) ? (raw as WireguardPeer[]) : undefined;
}

export type PeerPlan =
  | {
      status: 'plan';
      /** The peer set to render. Closed-world once celilo owns the tunnel. */
      render: WireguardPeer[];
      /**
       * What to write into `registered_peers`, or `null` when celilo already
       * holds a record and nothing needs writing.
       *
       * An EMPTY array is still a write, and that is the point: writing the key
       * is what CLAIMS the tunnel. Until it exists, celilo cannot tell a fleet
       * it has never owned from one it owns and that has no peers.
       */
      claim: WireguardPeer[] | null;
      /** On-box peers that neither source accounts for. Reported, never rendered. */
      drift: WireguardPeer[];
    }
  | {
      /**
       * An empty `peers` on a tunnel celilo has never owned, which is running
       * peers. Cannot be told apart from a stored default — refuse, never guess.
       */
      status: 'ambiguous-empty-declaration';
      onBox: WireguardPeer[];
    };

/**
 * Decide the peer set, from the three places peers can come from.
 *
 * `declared` is the operator's list; `registered` is celilo's own record
 * (`registered_peers` — written by celilo, and later by the self-service
 * manager; see wireguard-manager design D2); `onBox` is what the running config
 * actually holds.
 *
 * OWNERSHIP is the axis, and celilo's own marker is what carries it: while
 * `registered_peers` has never been written, the tunnel is not yet celilo's, and
 * the running peers may be state no one has told celilo about. Writing that key
 * — even as `[]` — claims the tunnel, and from then on the render is
 * closed-world and the box is never consulted for it again. That is what gives
 * adoption an END; the old module had none, so the box stayed the source of
 * truth forever (celilo#765).
 *
 * On the claiming deploy an ABSENT declaration adopts what is running, so an
 * operator does not have to transcribe the live peer list before celilo may own
 * the tunnel.
 *
 * An EMPTY declaration on that same deploy is REFUSED rather than obeyed, and
 * this is not defensiveness. celilo's own variable-default seeding wrote a real
 * `peers = []` row for every install of the previous module version that never
 * set one — which is precisely the adoption case. So on the installed base an
 * empty list is genuinely ambiguous: it means "adopt what is running" under the
 * version that stored it and "revoke everything" under this one. Guessing
 * "revoke" disconnects every client on a tunnel that is the operator's way into
 * a remote firewall. Guessing "adopt" silently keeps a peer the operator may
 * have meant to remove. Neither is celilo's to choose, and the ambiguity is
 * one-time: any deploy that claims the tunnel ends it.
 */
export function planPeers(input: {
  declared: DeclaredPeers;
  registered: DeclaredPeers;
  onBox: WireguardPeer[];
}): PeerPlan {
  const { declared, registered, onBox } = input;
  const claiming = registered === undefined;

  if (claiming && declared === undefined) {
    return { status: 'plan', render: onBox, claim: onBox, drift: [] };
  }
  if (claiming && declared?.length === 0 && onBox.length > 0) {
    return { status: 'ambiguous-empty-declaration', onBox };
  }

  // The operator's list wins over celilo's record for the same key: two keys
  // exist so a machine can never rewrite what an operator typed (design D2).
  const known = [...(declared ?? [])];
  const byKey = new Set(known.map((p) => p.public_key));
  for (const peer of registered ?? []) {
    if (!byKey.has(peer.public_key)) {
      known.push(peer);
      byKey.add(peer.public_key);
    }
  }

  return {
    status: 'plan',
    render: known,
    claim: claiming ? [] : null,
    drift: onBox.filter((p) => !byKey.has(p.public_key)),
  };
}

/**
 * Ensure `wg` is actually on the host.
 *
 * The module used to REFUSE when it was missing: `validate_config` ran
 * `wg --version` and failed the deploy with "wireguard-tools is not installed".
 * That is a deadlock on the one module where it matters most. The VPN is how an
 * operator reaches a remote firewall, so "go and install wireguard by hand on
 * the box first" asks them to use the access they are deploying this to obtain.
 * No other module makes the operator pre-install its software.
 *
 * It stayed invisible because the e2e firewall image baked `wireguard-tools` in,
 * so the rig proved the tunnel worked on a host where the package was already
 * present, which is the one host in the world that could not exercise this.
 *
 * `wireguard-tools`, not the `wireguard` metapackage: the kernel module has been
 * in-tree since 5.6, so the tools are the only part a modern host is missing,
 * and the metapackage drags in DKMS that cannot build in a container.
 *
 * Idempotent by construction: `apt-get` is not even consulted when `wg` is
 * already present, so the common path costs one `command -v`.
 */
export function buildEnsureToolsCommand(): string {
  return [
    'set -e',
    'if command -v wg >/dev/null 2>&1; then',
    '  echo CELILO_WG_PRESENT',
    'else',
    '  export DEBIAN_FRONTEND=noninteractive',
    '  apt-get update -qq',
    '  apt-get install -y -qq wireguard-tools',
    '  echo CELILO_WG_INSTALLED',
    'fi',
    // Verify rather than trust the exit code: an install that "succeeded" and
    // left no `wg` must fail here, not three steps later inside `wg genkey`.
    'command -v wg >/dev/null 2>&1',
  ].join('\n');
}

/**
 * Ensure the host holds a private key for this interface — ADOPTING the one in
 * a pre-existing config rather than generating a new one. Regenerating would
 * change the server's identity and invalidate every peer's configuration, which
 * on the admin tunnel means locking the operator out of the box the change is
 * being applied to.
 */
export function buildEnsureKeyCommand(iface: string): string {
  const conf = confPath(iface);
  const key = keyPath(iface);
  return [
    'set -e',
    'umask 077',
    'mkdir -p /etc/wireguard',
    `if [ ! -s ${key} ]; then`,
    `  if [ -f ${conf} ] && grep -qE '^[[:space:]]*PrivateKey' ${conf}; then`,
    `    sed -n 's/^[[:space:]]*PrivateKey[[:space:]]*=[[:space:]]*//p' ${conf} | head -1 > ${key}`,
    '    echo CELILO_KEY_ADOPTED',
    '  else',
    `    wg genkey > ${key}`,
    '    echo CELILO_KEY_GENERATED',
    '  fi',
    'else',
    '  echo CELILO_KEY_PRESENT',
    'fi',
    `chmod 600 ${key}`,
  ].join('\n');
}

/**
 * Splice key + body into the real config and activate it.
 *
 * `wg syncconf` on an already-up interface applies the delta WITHOUT bringing
 * the interface down — established sessions survive. `wg-quick up` only runs
 * when the interface is not already present, so a deploy over the tunnel does
 * not cut the connection carrying it.
 *
 * The rendered body is the WHOLE peer set. This used to append the previous
 * config's `[Peer]` blocks whenever module config declared none, which made the
 * box the standing source of truth for peers: the last peer could not be
 * revoked, and a hand-added peer was carried across every deploy forever
 * (celilo#765). Adoption is now an IMPORT done before the render — see
 * `planPeers` — so by the time this runs, celilo already holds every peer that
 * should survive.
 */
export function buildApplyTunnelCommand(iface: string): string {
  const conf = confPath(iface);
  const key = keyPath(iface);
  const body = bodyPath(iface);
  return [
    'set -e',
    'umask 077',
    // The staging file MUST be named `<interface>.conf`: `wg-quick` rejects any
    // other name outright ("The config file must be a valid interface name,
    // followed by .conf") — so a `mktemp` path fails validation before the
    // config is ever looked at, which reads as "your config is invalid" when
    // nothing is wrong with it. Hence a temp DIRECTORY holding the right
    // filename. Kept under /etc/wireguard (mode 0700 via umask) so the private
    // key never lands in a world-traversable /tmp.
    'TMPD=$(mktemp -d /etc/wireguard/.stage-XXXXXX)',
    `TMP="$TMPD/${iface}.conf"`,
    'printf "[Interface]\\n" > "$TMP"',
    `printf "PrivateKey = %s\\n" "$(cat ${key})" >> "$TMP"`,
    `cat ${body} >> "$TMP"`,
    // Validate before activating — a config wg-quick cannot parse must never
    // reach a live interface. Surface its stderr: the failure mode this guard
    // itself hit was a NAMING error reported as an invalid config.
    'if ! WG_ERR=$(wg-quick strip "$TMP" 2>&1 >/dev/null); then',
    '  rm -rf "$TMPD"; echo "CELILO_WG_INVALID: $WG_ERR" >&2; exit 3',
    'fi',
    `mv "$TMP" ${conf}`,
    'rm -rf "$TMPD"',
    `chmod 600 ${conf}`,
    // A temp file rather than process substitution: the remote login shell is
    // not guaranteed to be bash.
    `if ip link show ${iface} > /dev/null 2>&1; then`,
    `  STRIP=$(mktemp /etc/wireguard/.${iface}-strip.XXXXXX)`,
    `  wg-quick strip ${conf} > "$STRIP"`,
    `  wg syncconf ${iface} "$STRIP"`,
    '  rm -f "$STRIP"',
    '  echo CELILO_WG_SYNCED',
    'else',
    `  wg-quick up ${iface}`,
    '  echo CELILO_WG_UP',
    'fi',
    `systemctl enable wg-quick@${iface} > /dev/null 2>&1 || true`,
  ].join('\n');
}
