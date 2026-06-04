import { describe, expect, test } from 'bun:test';
import { registrableDomain } from './dns-internal';

describe('registrableDomain', () => {
  test('derives eTLD+1 for single-label TLDs', () => {
    expect(registrableDomain('apt.celilo.computer')).toBe('celilo.computer');
    expect(registrableDomain('www.celilo.computer')).toBe('celilo.computer');
    expect(registrableDomain('a.b.c.example.net')).toBe('example.net');
  });

  test('returns the registrable domain itself unchanged', () => {
    expect(registrableDomain('celilo.computer')).toBe('celilo.computer');
    expect(registrableDomain('example.net')).toBe('example.net');
  });

  test('handles multi-label public suffixes (the reason we use tldts)', () => {
    expect(registrableDomain('foo.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('example.co.uk')).toBe('example.co.uk');
  });

  test('tolerates a trailing dot and uppercase', () => {
    expect(registrableDomain('apt.celilo.computer.')).toBe('celilo.computer');
    expect(registrableDomain('APT.Celilo.Computer')).toBe('celilo.computer');
  });

  test('falls back to the de-dotted input when no registrable domain exists', () => {
    // A bare single label has no eTLD+1; callers still get a usable zone string.
    expect(registrableDomain('localhost')).toBe('localhost');
  });
});
