/**
 * What this provider has published, and for whom.
 *
 * Pure — no filesystem, no network, no celilo — so the capability, the removal
 * hook and the unit tests all drive the same functions.
 *
 * WHY A LEDGER EXISTS AT ALL. Every other provider can re-derive what it holds:
 * caddy reads `web_routes`, a firewall reads `port_forwards`. This one writes
 * files into a docroot on a host celilo does not govern, and a directory on
 * someone else's cPanel account carries no record of who asked for it. Without
 * this, removing a consumer would leave its site published under the host's
 * domain with nothing anywhere naming what to delete
 * (openspec/changes/consumer-removal-cleanup, D2/D10).
 *
 * Stored in this module's OWN config, the same way caddy-internal stores its
 * private routes — the state belongs to the provider that made it.
 */

/** One directory this provider wrote on a host, and the consumer it belongs to. */
export interface Publication {
  /** The CONSUMER that published it — what scopes withdrawal. */
  module_id: string;
  /** The domain the host serves it under. */
  hostname: string;
  /** The route, e.g. `/nexus`. Never `/` — that is the host's own site. */
  path: string;
  /** Absolute directory on the remote host, resolved at publish time. */
  destination: string;
}

function isPublication(value: unknown): value is Publication {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.module_id === 'string' &&
    typeof p.hostname === 'string' &&
    typeof p.path === 'string' &&
    typeof p.destination === 'string'
  );
}

/**
 * Parse the stored `publications` config value.
 *
 * Anything that is not an array of publication-shaped objects THROWS rather
 * than degrading to "nothing published": silently reading a hand-edited value as
 * empty would make the next removal report a clean withdrawal over a site that
 * is still live, which is the failure this ledger exists to prevent.
 */
export function parsePublications(value: unknown): Publication[] {
  if (value === undefined || value === null || value === '') return [];
  const raw = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(raw)) {
    throw new Error(
      `generic-cpanel-hosting-provider: 'publications' is not an array (${typeof raw}). It records what has been published on remote hosts — reading it as empty would strand every published site.`,
    );
  }
  for (const entry of raw) {
    if (!isPublication(entry)) {
      throw new Error(
        `generic-cpanel-hosting-provider: 'publications' holds a malformed entry: ${JSON.stringify(entry)}`,
      );
    }
  }
  return raw;
}

/** Record a publication, replacing any earlier one for the same (hostname, path). */
export function upsertPublication(publications: Publication[], entry: Publication): Publication[] {
  return [
    ...publications.filter((p) => !(p.hostname === entry.hostname && p.path === entry.path)),
    entry,
  ];
}

/** Everything one consumer published. */
export function publicationsOf(publications: Publication[], moduleId: string): Publication[] {
  return publications.filter((p) => p.module_id === moduleId);
}

/** Everything EXCEPT one consumer's — what the ledger becomes after a withdrawal. */
export function withoutConsumer(publications: Publication[], moduleId: string): Publication[] {
  return publications.filter((p) => p.module_id !== moduleId);
}
