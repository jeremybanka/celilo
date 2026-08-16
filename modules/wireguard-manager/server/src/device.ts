/**
 * The device record and its lifecycle.
 *
 * The app is the SOURCE OF TRUTH for who holds a device. The VPN provider keeps
 * a projection of that, reconciled one-directionally (app → provider), so this
 * file decides what the provider is eventually told.
 *
 * THE STATES ARE ABOUT PROVISIONING, NOT ABOUT WHETHER A CONFIG EXISTS. The
 * config is downloadable the moment the device is created (design D5): the
 * keypair is generated in the browser, so the file can be assembled before the
 * tunnel has heard of it. What the state says is whether the tunnel will yet
 * ACCEPT it. Showing that honestly beats gating the download on a reconcile the
 * user cannot see.
 *
 *     PENDING ──reconcile lands──▶ PROVISIONED ──revoked in UI──▶ REVOKED
 *        │                                                    (tombstone)
 *        └── registration rejected ──▶ FAILED (with the reason)
 *
 * CONNECTIVITY IS NOT A STATE. Whether a peer has ever handshaked is observable
 * from `wg show` on the host and is deliberately not stored — a stored copy of a
 * derivable fact is one careless read away from becoming an instruction, which
 * is how celilo#626 took five public names dark.
 */

export type DeviceState = 'pending' | 'provisioned' | 'revoked' | 'failed';

export interface DeviceRecord {
  id: string;
  /** Who holds it. Scoping is per-person: you see and revoke your own devices. */
  person: string;
  label: string;
  /** The client's PUBLIC key. The private half never reaches this app. */
  publicKey: string;
  /** Allocated from the pool at creation; fixed for the device's life. */
  address: string;
  state: DeviceState;
  /** Why provisioning failed. Set only in `failed`, and always set there. */
  failureReason?: string;
  createdAt: string;
  /** When the holder revoked it. Set only in `revoked`, and always set there. */
  revokedAt?: string;
}

/**
 * What the reconcile is told.
 *
 * Live devices and tombstones are SEPARATE fields rather than one list the
 * reader filters, because the whole safety property depends on the consumer
 * never inferring revocation from absence (design D6, guard 2). A shape that
 * hands back one list invites exactly that inference; this one has nothing to
 * infer from.
 */
export interface DeviceListing {
  /** Devices that should be registered on the tunnel. */
  active: DeviceRecord[];
  /**
   * Devices explicitly revoked. The reconcile revokes THESE — never whatever is
   * missing from `active`. A truncated page, a half-migrated database or an app
   * restored from an old backup all produce a short `active` list; under this
   * rule every one of them is harmless.
   */
  tombstones: DeviceRecord[];
}

/** A device the tunnel should carry: created, not revoked, not failed. */
export function isActive(device: DeviceRecord): boolean {
  return device.state === 'pending' || device.state === 'provisioned';
}

/** Split a device set into what the reconcile needs, in one pass. */
export function toListing(devices: Iterable<DeviceRecord>): DeviceListing {
  const active: DeviceRecord[] = [];
  const tombstones: DeviceRecord[] = [];
  for (const device of devices) {
    if (isActive(device)) active.push(device);
    else if (device.state === 'revoked') tombstones.push(device);
    // `failed` is neither: the tunnel never accepted it, so there is nothing to
    // register and nothing to revoke. It stays visible to its holder with the
    // reason, which is the only thing left that is useful about it.
  }
  return { active, tombstones };
}

export class InvalidTransitionError extends Error {}

/**
 * Apply a lifecycle transition, or refuse it.
 *
 * Refusing is the point. The reconcile writes provisioning results back per
 * device, and a late or duplicated write must not resurrect a device its holder
 * has revoked — that would hand back fleet-wide reach to someone who was
 * deliberately cut off, and it would look like an ordinary successful write.
 */
export function transition(
  device: DeviceRecord,
  to: DeviceState,
  options: { reason?: string; at: string } = { at: new Date().toISOString() },
): DeviceRecord {
  if (device.state === to) return device;

  // REVOKED IS TERMINAL. A revocation is a security decision by the holder, and
  // nothing arriving afterwards may undo it.
  if (device.state === 'revoked') {
    throw new InvalidTransitionError(
      `device ${device.id} is revoked and cannot become ${to}: revocation is final, and a reconcile result arriving after it must not restore access. Register a new device instead.`,
    );
  }

  if (to === 'failed') {
    if (!options.reason) {
      throw new InvalidTransitionError(
        `device ${device.id} cannot be marked failed without a reason: "failed" with no explanation tells its holder nothing they can act on`,
      );
    }
    return { ...device, state: 'failed', failureReason: options.reason };
  }

  if (to === 'revoked') {
    return { ...device, state: 'revoked', revokedAt: options.at, failureReason: undefined };
  }

  if (to === 'provisioned') {
    // A device that previously failed CAN become provisioned: the reconcile
    // retries, and a transient rejection (the provider briefly unreachable)
    // should heal rather than strand the device forever.
    return { ...device, state: 'provisioned', failureReason: undefined };
  }

  // Nothing legitimately goes back to pending; that would silently un-provision
  // a working device and make the UI lie about its reach.
  throw new InvalidTransitionError(
    `device ${device.id} cannot go from ${device.state} back to pending`,
  );
}
