import { describe, expect, it } from 'bun:test';
import {
  type CollectionRequirement,
  type VersionConstraint,
  compareVersions,
  formatConstraints,
  intersectConstraints,
  mergeAnsibleRequirements,
  parseSemanticVersion,
  parseVersionConstraint,
  satisfiesConstraint,
  satisfiesConstraints,
} from './dependencies';

describe('parseSemanticVersion', () => {
  it('parses valid semantic version', () => {
    const version = parseSemanticVersion('8.5.2');
    expect(version).toEqual({ major: 8, minor: 5, patch: 2 });
  });

  it('throws on invalid version', () => {
    expect(() => parseSemanticVersion('8.5')).toThrow('Invalid semantic version');
    expect(() => parseSemanticVersion('8')).toThrow('Invalid semantic version');
    expect(() => parseSemanticVersion('v8.5.2')).toThrow('Invalid semantic version');
  });
});

describe('compareVersions', () => {
  it('compares major versions', () => {
    const v8 = { major: 8, minor: 0, patch: 0 };
    const v9 = { major: 9, minor: 0, patch: 0 };
    expect(compareVersions(v8, v9)).toBeLessThan(0);
    expect(compareVersions(v9, v8)).toBeGreaterThan(0);
    expect(compareVersions(v8, v8)).toBe(0);
  });

  it('compares minor versions when major equal', () => {
    const v8_0 = { major: 8, minor: 0, patch: 0 };
    const v8_5 = { major: 8, minor: 5, patch: 0 };
    expect(compareVersions(v8_0, v8_5)).toBeLessThan(0);
    expect(compareVersions(v8_5, v8_0)).toBeGreaterThan(0);
  });

  it('compares patch versions when major and minor equal', () => {
    const v8_5_0 = { major: 8, minor: 5, patch: 0 };
    const v8_5_2 = { major: 8, minor: 5, patch: 2 };
    expect(compareVersions(v8_5_0, v8_5_2)).toBeLessThan(0);
    expect(compareVersions(v8_5_2, v8_5_0)).toBeGreaterThan(0);
  });
});

describe('parseVersionConstraint', () => {
  it('parses >= constraint', () => {
    const constraints = parseVersionConstraint('>=8.0.0');
    expect(constraints).toEqual([
      {
        operator: '>=',
        version: { major: 8, minor: 0, patch: 0 },
      },
    ]);
  });

  it('parses == constraint', () => {
    const constraints = parseVersionConstraint('==8.5.0');
    expect(constraints).toEqual([
      {
        operator: '==',
        version: { major: 8, minor: 5, patch: 0 },
      },
    ]);
  });

  it('parses range constraint', () => {
    const constraints = parseVersionConstraint('>=8.0.0,<10.0.0');
    expect(constraints).toHaveLength(2);
    expect(constraints[0]).toEqual({
      operator: '>=',
      version: { major: 8, minor: 0, patch: 0 },
    });
    expect(constraints[1]).toEqual({
      operator: '<',
      version: { major: 10, minor: 0, patch: 0 },
    });
  });

  it('throws on invalid constraint', () => {
    expect(() => parseVersionConstraint('invalid')).toThrow('Invalid version constraint');
    expect(() => parseVersionConstraint('>8')).toThrow('Invalid version constraint');
  });
});

describe('satisfiesConstraint', () => {
  it('checks >= constraint', () => {
    const constraint: VersionConstraint = {
      operator: '>=',
      version: { major: 8, minor: 0, patch: 0 },
    };

    expect(satisfiesConstraint({ major: 9, minor: 0, patch: 0 }, constraint)).toBe(true);
    expect(satisfiesConstraint({ major: 8, minor: 0, patch: 0 }, constraint)).toBe(true);
    expect(satisfiesConstraint({ major: 7, minor: 9, patch: 9 }, constraint)).toBe(false);
  });

  it('checks == constraint', () => {
    const constraint: VersionConstraint = {
      operator: '==',
      version: { major: 8, minor: 5, patch: 0 },
    };

    expect(satisfiesConstraint({ major: 8, minor: 5, patch: 0 }, constraint)).toBe(true);
    expect(satisfiesConstraint({ major: 8, minor: 5, patch: 1 }, constraint)).toBe(false);
    expect(satisfiesConstraint({ major: 9, minor: 0, patch: 0 }, constraint)).toBe(false);
  });

  it('checks < constraint', () => {
    const constraint: VersionConstraint = {
      operator: '<',
      version: { major: 10, minor: 0, patch: 0 },
    };

    expect(satisfiesConstraint({ major: 9, minor: 9, patch: 9 }, constraint)).toBe(true);
    expect(satisfiesConstraint({ major: 10, minor: 0, patch: 0 }, constraint)).toBe(false);
    expect(satisfiesConstraint({ major: 11, minor: 0, patch: 0 }, constraint)).toBe(false);
  });
});

describe('satisfiesConstraints', () => {
  it('checks multiple constraints', () => {
    const constraints = parseVersionConstraint('>=8.0.0,<10.0.0');

    expect(satisfiesConstraints({ major: 8, minor: 0, patch: 0 }, constraints)).toBe(true);
    expect(satisfiesConstraints({ major: 9, minor: 5, patch: 2 }, constraints)).toBe(true);
    expect(satisfiesConstraints({ major: 7, minor: 9, patch: 9 }, constraints)).toBe(false);
    expect(satisfiesConstraints({ major: 10, minor: 0, patch: 0 }, constraints)).toBe(false);
  });
});

describe('intersectConstraints', () => {
  it('returns empty array for empty input', () => {
    expect(intersectConstraints([])).toEqual([]);
  });

  it('returns single constraint set unchanged', () => {
    const constraints = parseVersionConstraint('>=8.0.0');
    expect(intersectConstraints([constraints])).toEqual(constraints);
  });

  it('merges compatible minimums (takes highest)', () => {
    const c1 = parseVersionConstraint('>=8.0.0');
    const c2 = parseVersionConstraint('>=9.0.0');

    const result = intersectConstraints([c1, c2]);
    expect(result).toEqual([{ operator: '>=', version: { major: 9, minor: 0, patch: 0 } }]);
  });

  it('finds range overlap', () => {
    const c1 = parseVersionConstraint('>=8.0.0,<10.0.0');
    const c2 = parseVersionConstraint('>=9.0.0,<11.0.0');

    const result = intersectConstraints([c1, c2]);
    expect(result).toHaveLength(2);
    expect(result?.[0]).toEqual({ operator: '>=', version: { major: 9, minor: 0, patch: 0 } });
    expect(result?.[1]).toEqual({ operator: '<', version: { major: 10, minor: 0, patch: 0 } });
  });

  it('detects conflicting ranges', () => {
    const c1 = parseVersionConstraint('>=8.0.0,<9.0.0');
    const c2 = parseVersionConstraint('>=9.0.0,<10.0.0');

    const result = intersectConstraints([c1, c2]);
    expect(result).toBeNull(); // No overlap
  });

  it('handles exact pins matching', () => {
    const c1 = parseVersionConstraint('==8.5.0');
    const c2 = parseVersionConstraint('==8.5.0');

    const result = intersectConstraints([c1, c2]);
    expect(result).toEqual([{ operator: '==', version: { major: 8, minor: 5, patch: 0 } }]);
  });

  it('detects conflicting exact pins', () => {
    const c1 = parseVersionConstraint('==8.5.0');
    const c2 = parseVersionConstraint('==9.0.0');

    const result = intersectConstraints([c1, c2]);
    expect(result).toBeNull();
  });

  it('checks exact pin against bounds', () => {
    const c1 = parseVersionConstraint('==8.5.0');
    const c2 = parseVersionConstraint('>=8.0.0,<9.0.0');

    const result = intersectConstraints([c1, c2]);
    expect(result).toEqual([{ operator: '==', version: { major: 8, minor: 5, patch: 0 } }]);
  });

  it('detects exact pin outside bounds', () => {
    const c1 = parseVersionConstraint('==10.0.0');
    const c2 = parseVersionConstraint('>=8.0.0,<9.0.0');

    const result = intersectConstraints([c1, c2]);
    expect(result).toBeNull();
  });
});

describe('mergeAnsibleRequirements', () => {
  it('merges compatible requirements', () => {
    const requirements: CollectionRequirement[] = [
      {
        name: 'community.general',
        constraints: parseVersionConstraint('>=8.0.0'),
        moduleId: 'module-a',
      },
      {
        name: 'community.general',
        constraints: parseVersionConstraint('>=9.0.0'),
        moduleId: 'module-b',
      },
    ];

    const result = mergeAnsibleRequirements(requirements);

    expect(result.success).toBe(true);
    expect(result.resolved).toHaveLength(1);
    expect(result.resolved[0].name).toBe('community.general');
    expect(result.resolved[0].satisfiesAll).toBe(true);
    expect(formatConstraints(result.resolved[0].constraints)).toBe('>=9.0.0');
  });

  it('detects conflicts', () => {
    const requirements: CollectionRequirement[] = [
      {
        name: 'community.general',
        constraints: parseVersionConstraint('>=8.0.0,<9.0.0'),
        moduleId: 'module-a',
        reason: 'Uses old API',
      },
      {
        name: 'community.general',
        constraints: parseVersionConstraint('>=9.0.0'),
        moduleId: 'module-b',
        reason: 'Requires new features',
      },
    ];

    const result = mergeAnsibleRequirements(requirements);

    expect(result.success).toBe(false);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts?.[0].collection).toBe('community.general');
    expect(result.conflicts?.[0].requirements).toHaveLength(2);
    expect(result.conflicts?.[0].requirements[0].moduleId).toBe('module-a');
    expect(result.conflicts?.[0].requirements[1].moduleId).toBe('module-b');
  });

  it('handles multiple collections', () => {
    const requirements: CollectionRequirement[] = [
      {
        name: 'community.general',
        constraints: parseVersionConstraint('>=8.0.0'),
        moduleId: 'module-a',
      },
      {
        name: 'ansible.posix',
        constraints: parseVersionConstraint('>=1.5.0'),
        moduleId: 'module-a',
      },
      {
        name: 'community.general',
        constraints: parseVersionConstraint('>=9.0.0'),
        moduleId: 'module-b',
      },
    ];

    const result = mergeAnsibleRequirements(requirements);

    expect(result.success).toBe(true);
    expect(result.resolved).toHaveLength(2);

    const general = result.resolved.find((r) => r.name === 'community.general');
    const posix = result.resolved.find((r) => r.name === 'ansible.posix');

    expect(general).toBeDefined();
    // biome-ignore lint/style/noNonNullAssertion: checked with toBeDefined() above
    expect(formatConstraints(general!.constraints)).toBe('>=9.0.0');

    expect(posix).toBeDefined();
    // biome-ignore lint/style/noNonNullAssertion: checked with toBeDefined() above
    expect(formatConstraints(posix!.constraints)).toBe('>=1.5.0');
  });
});

describe('formatConstraints', () => {
  it('formats single constraint', () => {
    const constraints = parseVersionConstraint('>=8.0.0');
    expect(formatConstraints(constraints)).toBe('>=8.0.0');
  });

  it('formats range constraint', () => {
    const constraints = parseVersionConstraint('>=8.0.0,<10.0.0');
    expect(formatConstraints(constraints)).toBe('>=8.0.0,<10.0.0');
  });

  it('formats exact pin', () => {
    const constraints = parseVersionConstraint('==8.5.0');
    expect(formatConstraints(constraints)).toBe('==8.5.0');
  });
});
