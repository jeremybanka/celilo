import { describe, expect, test } from 'bun:test';
import {
  type ModuleOwnerEntry,
  type ModuleOwnerPersistence,
  ModuleOwnerStore,
} from './module-owner-store';

/** In-memory persistence seam so the store is testable without the filesystem. */
function memPersistence(initial: ModuleOwnerEntry[] = []): ModuleOwnerPersistence & {
  saved: ModuleOwnerEntry[];
} {
  const state = { saved: [...initial] };
  return {
    saved: state.saved,
    load: () => [...state.saved],
    save(entries) {
      state.saved.length = 0;
      state.saved.push(...entries);
    },
  };
}

const fixedNow = () => '2026-01-01T00:00:00.000Z';

describe('ModuleOwnerStore', () => {
  test('claim records ownership of an unclaimed name', () => {
    const p = memPersistence();
    const store = new ModuleOwnerStore(p, fixedNow);
    const entry = store.claim('homebridge', 'alice', 'celilo-authors');
    expect(entry).toEqual({
      moduleName: 'homebridge',
      ownerSub: 'alice',
      claimedAt: fixedNow(),
      sourceGroup: 'celilo-authors',
    });
    expect(store.get('homebridge')?.ownerSub).toBe('alice');
    expect(p.saved).toHaveLength(1);
  });

  test('claim never steals an already-owned name (returns existing)', () => {
    const store = new ModuleOwnerStore(memPersistence(), fixedNow);
    store.claim('homebridge', 'alice', 'celilo-authors');
    const second = store.claim('homebridge', 'bob', 'celilo-authors');
    expect(second.ownerSub).toBe('alice');
    expect(store.get('homebridge')?.ownerSub).toBe('alice');
  });

  test('reassign overwrites an existing owner (admin path)', () => {
    const store = new ModuleOwnerStore(memPersistence(), fixedNow);
    store.claim('homebridge', 'alice', 'celilo-authors');
    const reassigned = store.reassign('homebridge', 'bob', 'admin-reassign');
    expect(reassigned.ownerSub).toBe('bob');
    expect(store.get('homebridge')?.ownerSub).toBe('bob');
    // No duplicate rows for the same name.
    expect(store.list().filter((e) => e.moduleName === 'homebridge')).toHaveLength(1);
  });

  test('reassign creates a record when the name was unclaimed', () => {
    const store = new ModuleOwnerStore(memPersistence(), fixedNow);
    store.reassign('caddy', 'carol', 'admin-reassign');
    expect(store.get('caddy')?.ownerSub).toBe('carol');
  });

  test('get returns undefined for an unclaimed name', () => {
    const store = new ModuleOwnerStore(memPersistence(), fixedNow);
    expect(store.get('nope')).toBeUndefined();
  });

  test('loads persisted entries on construction', () => {
    const p = memPersistence([
      { moduleName: 'caddy', ownerSub: 'dan', claimedAt: fixedNow(), sourceGroup: 'celilo-admins' },
    ]);
    const store = new ModuleOwnerStore(p, fixedNow);
    expect(store.get('caddy')?.ownerSub).toBe('dan');
    expect(store.list()).toHaveLength(1);
  });

  test('list returns a copy (mutating it does not affect the store)', () => {
    const store = new ModuleOwnerStore(memPersistence(), fixedNow);
    store.claim('a', 'x', 'g');
    const list = store.list();
    list.pop();
    expect(store.list()).toHaveLength(1);
  });
});
