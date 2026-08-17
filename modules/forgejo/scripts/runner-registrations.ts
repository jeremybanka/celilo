/**
 * Which module asked for which runner registration.
 *
 * Pure — no filesystem, no network, no celilo — so the capability, the removal
 * hook and the unit tests drive the same functions.
 *
 * WHY THIS LEDGER EXISTS. A registration token is per-SCOPE and rotating: two
 * modules registering runners against the same org share one token, and the
 * forge then holds two runners with no record of which module either belongs to.
 * Every other provider in celilo attributes state at the moment it mints it
 * (openspec/changes/consumer-removal-cleanup, D2) — here the minted thing is a
 * shared token, so the attribution has to be recorded alongside it instead.
 *
 * Without it, `on_consumer_removed` could list the runners at a scope and could
 * not tell them apart, which means the honest options were "delete nothing" or
 * "guess". Deleting a live CI runner on a guess is much worse than leaving one.
 *
 * Stored in forgejo's OWN module config, the way caddy-internal stores its
 * private routes: the state belongs to the provider that made it.
 *
 * (celilo#632 will move registration to Forgejo 15's `POST .../actions/runners`,
 * which returns a revocable runner id directly. When that lands the forge knows
 * the id first-hand and this ledger can go.)
 */

/** One runner registration, and the consumer it belongs to. */
export interface RunnerRegistration {
  /** The CONSUMER that asked for the token — what scopes withdrawal. */
  module_id: string;
  /** The `--name` that consumer registers its runner under. */
  runner_name: string;
  /** Scope the token was issued at, which is where the runner is listed. */
  scope: string;
  /** Organization / user login / repo owner. Absent for `instance` scope. */
  owner?: string;
  /** Repository name. Present only for `repo` scope. */
  repo?: string;
}

function isRegistration(value: unknown): value is RunnerRegistration {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.module_id === 'string' &&
    typeof r.runner_name === 'string' &&
    typeof r.scope === 'string'
  );
}

/**
 * Parse the stored `runner_registrations` config value.
 *
 * A malformed value THROWS rather than reading as "nothing registered": a silent
 * empty would make the next removal report a clean withdrawal over a runner that
 * is still claiming jobs.
 */
export function parseRunnerRegistrations(value: unknown): RunnerRegistration[] {
  if (value === undefined || value === null || value === '') return [];
  const raw = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(raw)) {
    throw new Error(
      `forgejo: 'runner_registrations' is not an array (${typeof raw}). It records which module owns which runner — reading it as empty would strand every registered runner.`,
    );
  }
  for (const entry of raw) {
    if (!isRegistration(entry)) {
      throw new Error(
        `forgejo: 'runner_registrations' holds a malformed entry: ${JSON.stringify(entry)}`,
      );
    }
  }
  return raw;
}

/**
 * Record a registration, replacing any earlier one for the same runner NAME.
 *
 * Keyed on the name rather than on (module, name) because the name is what the
 * forge sees: two modules cannot own one runner, and if a name changes hands the
 * later claim is the true one.
 */
export function upsertRunnerRegistration(
  registrations: RunnerRegistration[],
  entry: RunnerRegistration,
): RunnerRegistration[] {
  return [...registrations.filter((r) => r.runner_name !== entry.runner_name), entry];
}

/** Everything one consumer registered. */
export function registrationsOf(
  registrations: RunnerRegistration[],
  moduleId: string,
): RunnerRegistration[] {
  return registrations.filter((r) => r.module_id === moduleId);
}

/** Everything EXCEPT one consumer's — what the ledger becomes after a withdrawal. */
export function withoutConsumer(
  registrations: RunnerRegistration[],
  moduleId: string,
): RunnerRegistration[] {
  return registrations.filter((r) => r.module_id !== moduleId);
}
