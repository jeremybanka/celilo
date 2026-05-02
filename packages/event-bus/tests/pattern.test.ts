import { describe, it, expect } from 'bun:test';
import { compilePattern, matchPattern } from '../src/pattern';

describe('pattern', () => {
  it('matches an exact type', () => {
    const p = compilePattern('deploy.completed.lunacycle');
    expect(matchPattern(p, 'deploy.completed.lunacycle')).toBe(true);
    expect(matchPattern(p, 'deploy.completed.authentik')).toBe(false);
    expect(matchPattern(p, 'deploy.completed.lunacycle.beta')).toBe(false);
  });

  it('* matches exactly one segment', () => {
    const p = compilePattern('deploy.completed.*');
    expect(matchPattern(p, 'deploy.completed.lunacycle')).toBe(true);
    expect(matchPattern(p, 'deploy.completed.authentik')).toBe(true);
    expect(matchPattern(p, 'deploy.completed.foo.bar')).toBe(false);
    expect(matchPattern(p, 'deploy.completed')).toBe(false);
  });

  it('leading * works', () => {
    const p = compilePattern('*.failed');
    expect(matchPattern(p, 'deploy.failed')).toBe(true);
    expect(matchPattern(p, 'health-check.failed')).toBe(true);
    expect(matchPattern(p, 'deploy.something.failed')).toBe(false);
  });

  it('** matches one or more segments', () => {
    const p = compilePattern('deploy.**');
    expect(matchPattern(p, 'deploy.completed')).toBe(true);
    expect(matchPattern(p, 'deploy.completed.lunacycle')).toBe(true);
    expect(matchPattern(p, 'deploy.completed.lunacycle.beta')).toBe(true);
    expect(matchPattern(p, 'deploy')).toBe(false);
    expect(matchPattern(p, 'something.else')).toBe(false);
  });

  it('reports segment count for SQL fast-path', () => {
    expect(compilePattern('a.b.c').segmentCount).toBe(3);
    expect(compilePattern('a.*.c').segmentCount).toBe(3);
    expect(compilePattern('a.**').segmentCount).toBe(-1);
  });

  it('compiles to a valid SQL LIKE pattern', () => {
    expect(compilePattern('a.b.c').likePattern).toBe('a.b.c');
    expect(compilePattern('a.*.c').likePattern).toBe('a.%.c');
    expect(compilePattern('a.**').likePattern).toBe('a.%');
  });

  it('rejects empty patterns', () => {
    expect(() => compilePattern('')).toThrow();
  });

  it('rejects literal segments containing % or _', () => {
    expect(() => compilePattern('a.foo%bar.c')).toThrow();
    expect(() => compilePattern('a.foo_bar.c')).toThrow();
  });
});
