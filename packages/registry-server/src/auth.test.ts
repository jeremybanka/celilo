import { describe, expect, test } from 'bun:test';
import { ADMIN_SCOPE, TokenAuth, hashToken } from './auth';

describe('TokenAuth (package-scoped — ISS-0140)', () => {
  test('empty specs → no tokens; nothing authorizes', () => {
    const auth = new TokenAuth([]);
    expect(auth.hasTokens()).toBe(false);
    expect(auth.authorize('anything', 'caddy')).toBe(false);
    expect(auth.isAdmin('anything')).toBe(false);
  });

  test('admin-scoped token publishes ANY package', () => {
    const auth = new TokenAuth([{ token: 'admin-tok', scope: ADMIN_SCOPE }]);
    expect(auth.authorize('admin-tok', 'caddy')).toBe(true);
    expect(auth.authorize('admin-tok', 'lunacycle')).toBe(true);
    expect(auth.isAdmin('admin-tok')).toBe(true);
  });

  test('package-scoped token publishes ONLY its package', () => {
    const auth = new TokenAuth([{ token: 'luna-tok', scope: 'lunacycle' }]);
    expect(auth.authorize('luna-tok', 'lunacycle')).toBe(true);
    expect(auth.authorize('luna-tok', 'caddy')).toBe(false);
    // A scoped token is NOT an admin token — it cannot mint.
    expect(auth.isAdmin('luna-tok')).toBe(false);
  });

  test('unknown token never authorizes', () => {
    const auth = new TokenAuth([{ token: 'known', scope: 'lunacycle' }]);
    expect(auth.authorize('unknown', 'lunacycle')).toBe(false);
  });

  test('tokens are stored hashed, not in cleartext', () => {
    const auth = new TokenAuth([{ token: 'secret-token', scope: ADMIN_SCOPE }]);
    expect(JSON.stringify(auth)).not.toContain('secret-token');
  });

  test('tolerates a Bearer prefix and surrounding whitespace', () => {
    const auth = new TokenAuth([{ token: 'clean', scope: ADMIN_SCOPE }]);
    expect(auth.authorize('  clean  ', 'caddy')).toBe(true);
    expect(auth.authorize('Bearer clean', 'caddy')).toBe(true);
  });

  test('empty header rejected', () => {
    const auth = new TokenAuth([{ token: 'secret', scope: ADMIN_SCOPE }]);
    expect(auth.authorize('', 'caddy')).toBe(false);
    expect(auth.scopeOf('')).toBe(null);
  });

  test('addHashed / removeHashed manage minted tokens at runtime', () => {
    const auth = new TokenAuth([]);
    const hash = hashToken('minted-tok');
    auth.addHashed(hash, 'lunacycle');
    expect(auth.authorize('minted-tok', 'lunacycle')).toBe(true);
    auth.removeHashed(hash);
    expect(auth.authorize('minted-tok', 'lunacycle')).toBe(false);
  });
});

describe('TokenAuth.fromEnv (PUBLISH_TOKENS format)', () => {
  test('bare line → admin scope; "token pkg" line → scoped', () => {
    process.env.PUBLISH_TOKENS = 'admin-tok\nluna-tok lunacycle\n';
    const auth = TokenAuth.fromEnv();
    expect(auth.isAdmin('admin-tok')).toBe(true);
    expect(auth.authorize('luna-tok', 'lunacycle')).toBe(true);
    expect(auth.authorize('luna-tok', 'caddy')).toBe(false);
    process.env.PUBLISH_TOKENS = '';
  });

  test('blank lines ignored', () => {
    process.env.PUBLISH_TOKENS = '\n  \nt1\n';
    const auth = TokenAuth.fromEnv();
    expect(auth.hasTokens()).toBe(true);
    expect(auth.isAdmin('t1')).toBe(true);
    process.env.PUBLISH_TOKENS = '';
  });
});
