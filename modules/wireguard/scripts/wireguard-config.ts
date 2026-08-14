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
 *    regenerated; existing peers are preserved when config declares none; and
 *    changes reach a live interface via `wg syncconf`, which does not tear the
 *    interface down and does not drop established sessions.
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

/** Peer public keys present in a rendered/live wireguard config. */
export function parsePeerPublicKeys(confText: string): string[] {
  return [...confText.matchAll(/^\s*PublicKey\s*=\s*(\S+)/gm)].map((m) => m[1]);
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
 * `hasDeclaredPeers` false means module config declares no peers: the existing
 * `[Peer]` blocks are carried over instead of being wiped. That is what makes
 * the first adoption deploy safe — an operator does not have to transcribe the
 * running peer list into config before celilo may own the tunnel.
 */
export function buildApplyTunnelCommand(iface: string, hasDeclaredPeers: boolean): string {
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
    // No declared peers → preserve whatever the running config already had.
    ...(hasDeclaredPeers
      ? []
      : [
          `if [ -f ${conf} ]; then`,
          `  sed -n '/^[[:space:]]*\\[Peer\\]/,$p' ${conf} >> "$TMP" || true`,
          'fi',
        ]),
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
