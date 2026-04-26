import { describe, expect, test } from 'bun:test';
import { MissingProviderInputError, isMissingProviderInputError } from './errors';

describe('MissingProviderInputError', () => {
  test('exposes structured fields', () => {
    const err = new MissingProviderInputError({
      providerModuleId: 'namecheap',
      ensureId: 'managed_domain',
      value: 'celilo.computer',
      humanContext: 'register_route',
    });
    expect(err.providerModuleId).toBe('namecheap');
    expect(err.ensureId).toBe('managed_domain');
    expect(err.value).toBe('celilo.computer');
    expect(err.humanContext).toBe('register_route');
    expect(err.name).toBe('MissingProviderInputError');
    expect(err.message).toContain('namecheap');
    expect(err.message).toContain('managed_domain');
    expect(err.message).toContain('celilo.computer');
    expect(err.message).toContain('register_route');
  });

  test('humanContext is optional', () => {
    const err = new MissingProviderInputError({
      providerModuleId: 'p',
      ensureId: 'e',
      value: 'v',
    });
    expect(err.humanContext).toBeUndefined();
    expect(err.message).not.toContain('()');
  });

  test('is an Error subclass', () => {
    const err = new MissingProviderInputError({
      providerModuleId: 'p',
      ensureId: 'e',
      value: 'v',
    });
    expect(err).toBeInstanceOf(Error);
  });
});

describe('isMissingProviderInputError', () => {
  test('matches real instances', () => {
    const err = new MissingProviderInputError({
      providerModuleId: 'p',
      ensureId: 'e',
      value: 'v',
    });
    expect(isMissingProviderInputError(err)).toBe(true);
  });

  test('matches duck-typed objects (cross-bundle case)', () => {
    // Simulates the case where capabilities is bundled twice — the
    // class identity differs but the shape is preserved.
    const lookalike = {
      name: 'MissingProviderInputError',
      providerModuleId: 'namecheap',
      ensureId: 'managed_domain',
      value: 'celilo.computer',
    };
    expect(isMissingProviderInputError(lookalike)).toBe(true);
  });

  test('rejects plain Errors', () => {
    expect(isMissingProviderInputError(new Error('boom'))).toBe(false);
  });

  test('rejects non-objects', () => {
    expect(isMissingProviderInputError(undefined)).toBe(false);
    expect(isMissingProviderInputError(null)).toBe(false);
    expect(isMissingProviderInputError('a string')).toBe(false);
    expect(isMissingProviderInputError(42)).toBe(false);
  });

  test('rejects objects missing required fields', () => {
    expect(
      isMissingProviderInputError({
        name: 'MissingProviderInputError',
        providerModuleId: 'p',
        // missing ensureId, value
      }),
    ).toBe(false);
  });
});
