/**
 * @celilo/capabilities - control-plane VPN capability interface
 *
 * Shape of the `control_plane_vpn` capability. Provided by the module that
 * terminates the control-plane VPN (`wireguard`); consumed by anything that
 * enrols clients onto it — today the self-service manager.
 *
 * Three properties shape this contract, and each one is load-bearing rather
 * than stylistic:
 *
 * 1. **No private key, anywhere.** Registration is by PUBLIC key and address.
 *    The client generates its own keypair and keeps the private half; the
 *    server's private key is generated and read only on the host it runs on.
 *    Nothing in this file names a private key, and nothing should ever return
 *    one — the whole point is that a future distribution UI has no leak to undo.
 *
 * 2. **Everyone registered here is a fleet administrator.** The tunnel's client
 *    subnet is a registered TRUSTED SOURCE, which grants an origin subnet reach
 *    into every managed zone (`apps/celilo/src/services/trusted-sources.ts`).
 *    WireGuard's server-side `AllowedIPs` is crypto-key routing, not access
 *    control, so there is no per-peer narrowing to reach for. A consumer that
 *    puts a friendly web form in front of `registerClient` is handing out fleet
 *    access, and must gate it accordingly (design D9).
 *
 * 3. **The consumer allocates addresses; the provider only validates.** The
 *    protocol routes by a static key-to-address map the server must hold before
 *    the client connects, so there is no dynamic assignment to defer to. celilo's
 *    IPAM deliberately does not cover VPN clients (`apps/celilo/src/ipam/allocator.ts`
 *    aliases `IpamZone` to `AllocatableZone` precisely so a zone it stops
 *    allocating for cannot be missed), and its records key on a VMID a peer does
 *    not have. So the provider reserves a POOL, publishes it here, and the
 *    consumer allocates from it — see `clientPool` (design D4).
 */

/** One client registration request. Public key only — never a private key. */
export interface RegisterClientRequest {
  /**
   * The client's PUBLIC key. 44 base64 characters ending in `=`, which is what
   * `wg pubkey` emits — validated by the provider rather than trusted, because
   * a private key pasted into this field would be persisted in module config,
   * the one place key material must never reach.
   */
  publicKey: string;
  /**
   * The client's tunnel address, allocated by the consumer from `clientPool`.
   * A single host address (e.g. `10.255.255.130/32`), not a range: it becomes
   * the peer's `AllowedIPs`, and a wider mask would route other clients' traffic
   * to this one.
   */
  address: string;
  /** Human label, so an operator reading module config can tell who this is. */
  label: string;
}

/** What a consumer needs to know after registering. */
export interface RegisterClientResult {
  /**
   * False when the client was already registered with the same key and address.
   * Registration is idempotent on the public key, so a consumer replaying a
   * reconcile does not need to track what it has already sent.
   */
  created: boolean;
}

export interface RevokeClientRequest {
  /** The PUBLIC key of the client to revoke. */
  publicKey: string;
}

export interface RevokeClientResult {
  /**
   * False when nothing was registered under that key.
   *
   * Revoking an unknown client is NOT an error. A reconcile driven by tombstones
   * re-sends revocations it has already applied, and a provider that threw would
   * turn a correct, idempotent retry into a failed delivery. It is also how the
   * operator-declared peers stay safe: a key that only appears in `peers` is not
   * registered, so it reports `revoked: false` and is left exactly where it is.
   */
  revoked: boolean;
}

/** One registered client, as the provider holds it. */
export interface RegisteredClient {
  publicKey: string;
  address: string;
  label: string;
  /** ISO 8601. Whoever holds this device has had fleet reach since this time. */
  registeredAt: string;
}

/**
 * The facts a client configuration needs and cannot derive for itself.
 *
 * Deliberately does NOT carry connection state. Whether a peer has ever
 * handshaked is observable live from `wg show` on the host; storing it would
 * make a derivable value into a stored one, which is exactly the shape that
 * took five public names dark in celilo#626 when a frozen copy was faithfully
 * republished. A consumer that wants liveness reads it live.
 */
export interface ControlPlaneVpnEndpoint {
  /** What a client dials — `host:port`. A name when one is published, else literal. */
  endpoint: string;
  /**
   * The server's PUBLIC key, read live off the host with `wg pubkey` rather
   * than stored, so it cannot drift from the key the tunnel is actually using.
   */
  serverPublicKey: string;
  /**
   * The CIDR a consumer may allocate client addresses from — a strict subset of
   * the tunnel's client subnet, reserved so the consumer's allocator and the
   * operator's hand-declared statics cannot collide. The provider refuses a
   * declared peer inside it at `validate_config`, which is where a bad split is
   * caught (design D4).
   */
  clientPool: string;
}

export interface ControlPlaneVpnCapability {
  /**
   * Register a client. Idempotent on the public key.
   *
   * Throws, naming the offending value, when the address is outside
   * `clientPool`, when the address is already taken by a different key, or when
   * the public key is malformed. The pool exists so that the *expected*
   * rejection never happens — a consumer allocating correctly should never see
   * one — but the check stays, because a pool is a convention and this is a
   * trust boundary.
   */
  registerClient(request: RegisterClientRequest): Promise<RegisterClientResult>;

  /**
   * Revoke a registered client. Never throws for an unknown key.
   *
   * Can only reach clients registered THROUGH this capability. A peer the
   * operator declared by hand is structurally out of reach — the two live under
   * different keys — so a consumer bug cannot revoke an operator's peer.
   */
  revokeClient(request: RevokeClientRequest): Promise<RevokeClientResult>;

  /** Every client registered through this capability. */
  listClients(): Promise<RegisteredClient[]>;

  /** Endpoint, server public key and pool — read live, never a stored copy. */
  getEndpoint(): Promise<ControlPlaneVpnEndpoint>;
}
