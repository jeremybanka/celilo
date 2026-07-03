/**
 * Parse an npm publish PUT body.
 *
 * The npm publish protocol PUTs to `/<pkg>` (URL-encoded scope) a
 * single JSON document shaped like a packument, carrying the new
 * version's manifest under `versions` and the tarball bytes,
 * base64-encoded, under `_attachments`:
 *
 *   {
 *     "_id": "@celilo/cli",
 *     "name": "@celilo/cli",
 *     "dist-tags": { "latest": "1.2.3" },
 *     "versions": {
 *       "1.2.3": { ..., "dist": { "integrity": "sha512-…", "tarball": "…" } }
 *     },
 *     "_attachments": {
 *       "cli-1.2.3.tgz": { "content_type": "application/octet-stream",
 *                          "data": "<base64>", "length": 12345 }
 *     }
 *   }
 *
 * A publish carries exactly one new version and one attachment. We
 * extract the version, decode the tarball bytes, and pull the
 * publisher-declared integrity (if present) so the caller can verify
 * the uploaded bytes at the trust boundary.
 *
 * Shape borrowed from the packument surface already parsed in
 * upstream.ts; kept as narrow structural checks (this is external
 * input — Rule 3.7).
 */

import { Buffer } from 'node:buffer';

export class PublishBodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishBodyError';
  }
}

export interface ParsedPublish {
  /** Package name, e.g. `@celilo/cli`. */
  name: string;
  /** The single version being published. */
  version: string;
  /** Decoded tarball bytes. */
  tarball: Uint8Array;
  /** Publisher-declared sha-512 integrity from the version manifest, if any. */
  declaredIntegrity?: string;
  /** The full version manifest (its package.json) — retained so we can serve a packument. */
  manifest: Record<string, unknown>;
  /** dist-tags declared by the publish, e.g. `{ latest: "1.2.3" }`. */
  distTags: Record<string, string>;
}

export function parsePublishBody(name: string, body: unknown): ParsedPublish {
  if (!body || typeof body !== 'object') {
    throw new PublishBodyError('publish body must be a JSON object');
  }
  const doc = body as Record<string, unknown>;

  if (typeof doc.name === 'string' && doc.name !== name) {
    throw new PublishBodyError(
      `publish body name "${doc.name}" does not match URL package "${name}"`,
    );
  }

  const version = singleKey(doc.versions, 'versions');
  const attachmentName = singleKey(doc._attachments, '_attachments');

  const attachment = (doc._attachments as Record<string, unknown>)[attachmentName];
  if (!attachment || typeof attachment !== 'object') {
    throw new PublishBodyError(`_attachments["${attachmentName}"] is not an object`);
  }
  const data = (attachment as Record<string, unknown>).data;
  if (typeof data !== 'string' || data.length === 0) {
    throw new PublishBodyError(`_attachments["${attachmentName}"].data must be a base64 string`);
  }

  const tarball = new Uint8Array(Buffer.from(data, 'base64'));
  if (tarball.byteLength === 0) {
    throw new PublishBodyError(`_attachments["${attachmentName}"].data decoded to zero bytes`);
  }

  const manifest = (doc.versions as Record<string, unknown>)[version];
  if (!manifest || typeof manifest !== 'object') {
    throw new PublishBodyError(`publish body versions["${version}"] is not an object`);
  }

  return {
    name,
    version,
    tarball,
    declaredIntegrity: distIntegrity(doc.versions, version),
    manifest: manifest as Record<string, unknown>,
    distTags: parseDistTags(doc['dist-tags'], version),
  };
}

/**
 * Extract the publish's dist-tags. npm always sends a `dist-tags`
 * object naming the version being published (usually `latest`, or the
 * `--tag` value). Fall back to `{ latest: <version> }` when absent so
 * a bare `bun add <pkg>` can still resolve a local-only publish.
 */
function parseDistTags(distTags: unknown, version: string): Record<string, string> {
  if (!distTags || typeof distTags !== 'object') return { latest: version };
  const out: Record<string, string> = {};
  for (const [tag, v] of Object.entries(distTags as Record<string, unknown>)) {
    if (typeof v === 'string') out[tag] = v;
  }
  return Object.keys(out).length > 0 ? out : { latest: version };
}

/**
 * A publish document has exactly one key under `versions` and one
 * under `_attachments`. Enforce that and return the key.
 */
function singleKey(obj: unknown, field: string): string {
  if (!obj || typeof obj !== 'object') {
    throw new PublishBodyError(`publish body "${field}" must be an object`);
  }
  const keys = Object.keys(obj as Record<string, unknown>);
  if (keys.length !== 1) {
    throw new PublishBodyError(
      `publish body "${field}" must carry exactly one entry, got ${keys.length}`,
    );
  }
  return keys[0];
}

function distIntegrity(versions: unknown, version: string): string | undefined {
  const v = (versions as Record<string, unknown>)[version];
  if (!v || typeof v !== 'object') return undefined;
  const dist = (v as Record<string, unknown>).dist;
  if (!dist || typeof dist !== 'object') return undefined;
  const integrity = (dist as Record<string, unknown>).integrity;
  return typeof integrity === 'string' ? integrity : undefined;
}
