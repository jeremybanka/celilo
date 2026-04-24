import { createHash } from 'node:crypto';

/**
 * SHA-256 hashed token auth. Tokens never leave the caller's memory in cleartext
 * once the server starts — the set stores only hashes. Rotation = restart with
 * a new PUBLISH_TOKENS env var.
 */
export class TokenAuth {
  private readonly hashedTokens: Set<string>;

  constructor(rawTokens: string[]) {
    this.hashedTokens = new Set(
      rawTokens
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => createHash('sha256').update(t).digest('hex')),
    );
  }

  static fromEnv(): TokenAuth {
    const raw = process.env.PUBLISH_TOKENS ?? '';
    const tokens = raw.split('\n').filter(Boolean);
    return new TokenAuth(tokens);
  }

  /** If no tokens are configured, the server treats every publish as unauthorized. */
  hasTokens(): boolean {
    return this.hashedTokens.size > 0;
  }

  verify(token: string): boolean {
    if (!token) return false;
    const hashed = createHash('sha256').update(token.trim()).digest('hex');
    return this.hashedTokens.has(hashed);
  }
}
