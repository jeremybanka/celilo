/**
 * Publish-token auth for the write path (openspec/changes/private-npm-registry/proposal.md Phase 3.1,
 * decision 7). Same SHA-256 token model as packages/registry-server/src/auth.ts,
 * minus the per-package scoping — the cache node accepts a static, operator-set
 * set of tokens; on-demand minting/revocation is the npm_registry capability
 * (Phase 4), out of scope here.
 *
 *   PUBLISH_TOKENS env — newline-separated raw tokens. Any valid token may
 *   publish. Stored SHA-256 hashed; cleartext never lives in the auth set.
 *
 * Reads are governed separately (public_read; a mirror is open by default) —
 * this only gates PUT.
 */

import { createHash } from 'node:crypto';

/** SHA-256 of a token (trimmed). */
export function hashToken(token: string): string {
  return createHash('sha256').update(token.trim()).digest('hex');
}

/** Strip an optional `Bearer ` prefix and surrounding whitespace from a header. */
function bareToken(header: string): string {
  return header.replace(/^Bearer\s+/i, '').trim();
}

export class PublishAuth {
  private readonly hashes = new Set<string>();

  /** @param rawTokens newline-separated raw tokens (the PUBLISH_TOKENS format). */
  constructor(rawTokens = '') {
    for (const line of rawTokens.split('\n')) {
      const t = line.trim();
      if (t) this.hashes.add(hashToken(t));
    }
  }

  /** If no tokens are configured, every write is unauthorized (fail-closed). */
  hasTokens(): boolean {
    return this.hashes.size > 0;
  }

  /** True when the Authorization header carries a configured publish token. */
  authorize(authHeader: string | null): boolean {
    const t = bareToken(authHeader ?? '');
    if (!t) return false;
    return this.hashes.has(hashToken(t));
  }
}
