/**
 * The reconcile decision, as a pure function.
 *
 * The app is the source of truth for who holds a device; the VPN provider keeps
 * a projection. This decides what to tell the provider, and it is the piece
 * where getting it wrong revokes people's access — so it is separated from
 * every I/O concern and tested against an explicit table rather than only
 * through the e2e (design D6).
 *
 * TWO INDEPENDENT GUARDS, because one has not been enough (celilo#626).
 *
 * GUARD 1 — a failed read is not an empty answer. `ClientReadResult` is a
 * discriminated union, not `DeviceRecord[] | null` and never a bare array with
 * an empty fallback. `planReconcile` cannot even be CALLED with an unreadable
 * result: it takes the `read` variant only, so the mistake fails to compile
 * rather than failing quietly at 3am. The caller must narrow, and the only
 * thing it can do with `unreadable` is throw.
 *
 * GUARD 2 — an empty answer is not a revocation. Revocation is driven by
 * explicit TOMBSTONES the app returns; absence from the active list means "I
 * know nothing about this", which is not "remove it". That is what makes a
 * truncated page, a half-migrated database, a paginated endpoint whose second
 * page never arrives, and an app restored from an old backup all harmless. Each
 * of those produces a SHORT list, and under this rule a short list revokes
 * nothing.
 *
 * Guard 1 alone would not cover any of them — they are successful reads of
 * wrong data. That is why there are two.
 */

/** One device as the app reports it. */
export interface AppDevice {
  id: string;
  publicKey: string;
  address: string;
  label: string;
}

/**
 * What the app says. A discriminated union so a caller cannot treat a failure
 * as "no devices" — the shape has to make the mistake fail to compile.
 */
export type ClientReadResult =
  | { status: 'read'; active: AppDevice[]; tombstones: AppDevice[] }
  | { status: 'unreadable'; reason: string };

/** A client the provider currently carries. */
export interface RegisteredClient {
  publicKey: string;
  address: string;
  label: string;
}

export interface ReconcilePlan {
  /** Register these — in the app's active list, not yet on the tunnel. */
  toRegister: AppDevice[];
  /** Revoke these — TOMBSTONED by the app and still on the tunnel. */
  toRevoke: RegisteredClient[];
  /**
   * Carried by the provider, unknown to the app, and NOT tombstoned.
   *
   * Deliberately not revoked. An app restored from an old backup returns a list
   * missing everything added since; those devices keep working and surface here
   * instead of being cut off. Reported so an operator can see the divergence —
   * which is the point, because silence would make it indistinguishable from
   * agreement.
   */
  orphans: RegisteredClient[];
}

/**
 * Decide what to change on the provider.
 *
 * Takes the `read` variant ONLY. That is guard 1 expressed in the type system:
 * there is no argument shape that lets an unreadable poll reach this function,
 * so it cannot be the thing that mistakes a network failure for an empty fleet.
 */
export function planReconcile(
  app: Extract<ClientReadResult, { status: 'read' }>,
  registered: RegisteredClient[],
): ReconcilePlan {
  const registeredByKey = new Map(registered.map((c) => [c.publicKey, c]));
  const activeKeys = new Set(app.active.map((d) => d.publicKey));
  const tombstonedKeys = new Set(app.tombstones.map((d) => d.publicKey));

  // Registration is idempotent on the provider, but sending only what is
  // missing keeps a steady-state reconcile silent rather than re-asserting the
  // whole fleet every tick — which matters when the log is how an operator
  // notices something changing.
  //
  // A TOMBSTONED KEY IS NEVER REGISTERED, even when the same response also
  // lists it as active. That combination is contradictory input, and the two
  // readings are not equally safe: registering a device its holder revoked
  // hands fleet-wide reach back to someone deliberately cut off, while
  // declining to register a live device costs one tick. Without this clause the
  // contradiction resolves the wrong way precisely when the device is NOT yet
  // on the tunnel — the case where the damage is new rather than merely
  // prolonged.
  const toRegister = app.active.filter(
    (d) => !registeredByKey.has(d.publicKey) && !tombstonedKeys.has(d.publicKey),
  );

  // ONLY tombstones. Never `registered.filter(c => !activeKeys.has(...))`,
  // which is the one-line version of this function that revokes everyone the
  // moment the app returns a short list.
  const toRevoke: RegisteredClient[] = [];
  for (const key of tombstonedKeys) {
    const client = registeredByKey.get(key);
    if (client) toRevoke.push(client);
  }

  const orphans = registered.filter(
    (c) => !activeKeys.has(c.publicKey) && !tombstonedKeys.has(c.publicKey),
  );

  return { toRegister, toRevoke, orphans };
}

/**
 * A device the app lists as active AND tombstoned at once.
 *
 * Contradictory input, and the safe reading is the revocation: a device its
 * holder revoked must not stay registered because the same response also listed
 * it as live. Callers surface this rather than silently picking a side.
 */
export function contradictions(app: Extract<ClientReadResult, { status: 'read' }>): AppDevice[] {
  const tombstoned = new Set(app.tombstones.map((d) => d.publicKey));
  return app.active.filter((d) => tombstoned.has(d.publicKey));
}
