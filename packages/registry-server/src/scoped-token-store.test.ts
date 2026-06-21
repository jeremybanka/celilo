import { describe, expect, test } from 'bun:test';
import { hashToken } from './auth';
import {
  type ScopedTokenEntry,
  type ScopedTokenPersistence,
  ScopedTokenStore,
} from './scoped-token-store';

/** In-memory persistence so the store is testable without the filesystem. */
function memoryPersistence(seed: ScopedTokenEntry[] = []): ScopedTokenPersistence & {
  saved: ScopedTokenEntry[];
} {
  const state = { saved: [...seed] };
  return {
    saved: state.saved,
    load() {
      return [...state.saved];
    },
    save(entries) {
      state.saved.length = 0;
      state.saved.push(...entries);
    },
  };
}

/** Deterministic token generator (avoids randomness in assertions). */
function seqGen() {
  let n = 0;
  return () => `tok-${++n}`;
}

describe('ScopedTokenStore.mint (ISS-0140)', () => {
  test('mints a scoped token and persists only the hash', () => {
    const p = memoryPersistence();
    const store = new ScopedTokenStore(p, seqGen(), () => '2026-06-20T00:00:00Z');
    const { token, entry, revokedHashes } = store.mint('celilo/lunacycle', 'lunacycle');

    expect(token).toBe('tok-1');
    expect(entry.scope).toBe('lunacycle');
    expect(entry.repo).toBe('celilo/lunacycle');
    expect(entry.hash).toBe(hashToken('tok-1'));
    expect(revokedHashes).toEqual([]);
    // Persisted form holds the hash, never the cleartext token.
    expect(JSON.stringify(p.saved)).not.toContain('tok-1');
    expect(p.saved).toHaveLength(1);
  });

  test('re-minting for the same repo rotates the token (reconcile)', () => {
    const p = memoryPersistence();
    const store = new ScopedTokenStore(p, seqGen(), () => 't');
    const first = store.mint('celilo/lunacycle', 'lunacycle');
    const second = store.mint('celilo/lunacycle', 'lunacycle');

    expect(second.token).toBe('tok-2');
    expect(second.revokedHashes).toEqual([first.entry.hash]);
    // Still exactly one active token for the repo.
    expect(store.list().filter((e) => e.repo === 'celilo/lunacycle')).toHaveLength(1);
    expect(store.list()).toHaveLength(1);
  });

  test('different repos coexist independently', () => {
    const store = new ScopedTokenStore(memoryPersistence(), seqGen(), () => 't');
    store.mint('celilo/lunacycle', 'lunacycle');
    store.mint('celilo/caddy', 'caddy');
    expect(store.list()).toHaveLength(2);
  });
});

describe('ScopedTokenStore.revoke', () => {
  test('removes all tokens for a repo and returns their hashes', () => {
    const store = new ScopedTokenStore(memoryPersistence(), seqGen(), () => 't');
    const { entry } = store.mint('celilo/lunacycle', 'lunacycle');
    const removed = store.revoke('celilo/lunacycle');
    expect(removed).toEqual([entry.hash]);
    expect(store.list()).toHaveLength(0);
  });

  test('revoking an unknown repo is a no-op', () => {
    const store = new ScopedTokenStore(memoryPersistence(), seqGen(), () => 't');
    expect(store.revoke('celilo/nope')).toEqual([]);
  });
});

describe('ScopedTokenStore startup load', () => {
  test('loads persisted entries on construction', () => {
    const seed: ScopedTokenEntry[] = [
      { hash: hashToken('x'), scope: 'caddy', repo: 'celilo/caddy', mintedAt: 't' },
    ];
    const store = new ScopedTokenStore(memoryPersistence(seed), seqGen(), () => 't');
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]?.repo).toBe('celilo/caddy');
  });
});
