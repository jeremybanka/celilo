import { describe, expect, test } from 'vitest';
import {
  WELL_KNOWN_CAPABILITIES,
  getCapabilityDataSchema,
  getSupportedCapabilities,
  getWellKnownCapability,
  isWellKnown,
  validateZoneRequirement,
} from './well-known';

describe('Well-Known Capabilities Registry', () => {
  describe('WELL_KNOWN_CAPABILITIES', () => {
    test('should have public_web capability', () => {
      expect(WELL_KNOWN_CAPABILITIES.public_web).toBeDefined();
      expect(WELL_KNOWN_CAPABILITIES.public_web.canonical_hostname).toBe('www');
      expect(WELL_KNOWN_CAPABILITIES.public_web.required_zone).toBe('dmz');
      expect(WELL_KNOWN_CAPABILITIES.public_web.zone_enforced).toBe(true);
    });

    test('should have dns_external capability', () => {
      expect(WELL_KNOWN_CAPABILITIES.dns_external).toBeDefined();
      expect(WELL_KNOWN_CAPABILITIES.dns_external.canonical_hostname).toBe('dns-ext');
      expect(WELL_KNOWN_CAPABILITIES.dns_external.required_zone).toBe('external');
      expect(WELL_KNOWN_CAPABILITIES.dns_external.zone_enforced).toBe(true);
    });

    test('should have dns_internal capability', () => {
      expect(WELL_KNOWN_CAPABILITIES.dns_internal).toBeDefined();
      expect(WELL_KNOWN_CAPABILITIES.dns_internal.canonical_hostname).toBe('dns-int');
      expect(WELL_KNOWN_CAPABILITIES.dns_internal.required_zone).toBe('app');
      expect(WELL_KNOWN_CAPABILITIES.dns_internal.zone_enforced).toBe(true);
    });

    test('should have auth capability', () => {
      expect(WELL_KNOWN_CAPABILITIES.auth).toBeDefined();
      expect(WELL_KNOWN_CAPABILITIES.auth.canonical_hostname).toBe('auth');
      expect(WELL_KNOWN_CAPABILITIES.auth.required_zone).toBe('secure');
      expect(WELL_KNOWN_CAPABILITIES.auth.zone_enforced).toBe(true);
    });

    test('should have database capability', () => {
      expect(WELL_KNOWN_CAPABILITIES.database).toBeDefined();
      expect(WELL_KNOWN_CAPABILITIES.database.canonical_hostname).toBe('db');
      expect(WELL_KNOWN_CAPABILITIES.database.required_zone).toBe('secure');
      expect(WELL_KNOWN_CAPABILITIES.database.zone_enforced).toBe(true);
    });

    test('all capabilities should have required fields', () => {
      for (const [name, capability] of Object.entries(WELL_KNOWN_CAPABILITIES)) {
        expect(capability.canonical_hostname, `${name} missing canonical_hostname`).toBeDefined();
        expect(capability.required_zone, `${name} missing required_zone`).toBeDefined();
        expect(capability.zone_enforced, `${name} missing zone_enforced`).toBeDefined();
        expect(capability.data_schema, `${name} missing data_schema`).toBeDefined();
      }
    });

    test('all capabilities should have zone_enforced=true in Phase 0', () => {
      for (const [name, capability] of Object.entries(WELL_KNOWN_CAPABILITIES)) {
        expect(capability.zone_enforced, `${name} should have zone_enforced=true`).toBe(true);
      }
    });
  });

  describe('isWellKnown', () => {
    test('should return true for well-known capabilities', () => {
      expect(isWellKnown('public_web')).toBe(true);
      expect(isWellKnown('dns_external')).toBe(true);
      expect(isWellKnown('dns_internal')).toBe(true);
      expect(isWellKnown('auth')).toBe(true);
      expect(isWellKnown('database')).toBe(true);
    });

    test('should return false for unknown capabilities', () => {
      expect(isWellKnown('unknown_capability')).toBe(false);
      expect(isWellKnown('custom_service')).toBe(false);
      expect(isWellKnown('')).toBe(false);
    });
  });

  describe('getWellKnownCapability', () => {
    test('should return capability for well-known name', () => {
      const capability = getWellKnownCapability('public_web');

      expect(capability.canonical_hostname).toBe('www');
      expect(capability.required_zone).toBe('dmz');
    });

    test('should throw error for unknown capability', () => {
      expect(() => getWellKnownCapability('unknown')).toThrow('Unknown capability: unknown');
      expect(() => getWellKnownCapability('unknown')).toThrow(
        'Supported capabilities: public_web, dns_external, dns_internal, auth, database',
      );
    });
  });

  describe('getSupportedCapabilities', () => {
    test('should return all capability names', () => {
      const capabilities = getSupportedCapabilities();

      expect(capabilities).toContain('public_web');
      expect(capabilities).toContain('dns_external');
      expect(capabilities).toContain('dns_internal');
      expect(capabilities).toContain('auth');
      expect(capabilities).toContain('database');
      expect(capabilities.length).toBe(5);
    });
  });

  describe('validateZoneRequirement', () => {
    test('should validate correct zone for public_web', () => {
      const result = validateZoneRequirement('public_web', 'dmz');

      expect(result.valid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    test('should reject wrong zone for public_web', () => {
      const result = validateZoneRequirement('public_web', 'app');

      expect(result.valid).toBe(false);
      expect(result.required_zone).toBe('dmz');
      expect(result.error).toContain("Capability 'public_web' requires zone='dmz'");
      expect(result.error).toContain("Plugin specifies zone='app'");
    });

    test('should validate correct zone for auth', () => {
      const result = validateZoneRequirement('auth', 'secure');

      expect(result.valid).toBe(true);
    });

    test('should reject wrong zone for auth', () => {
      const result = validateZoneRequirement('auth', 'dmz');

      expect(result.valid).toBe(false);
      expect(result.required_zone).toBe('secure');
      expect(result.error).toContain("Capability 'auth' requires zone='secure'");
    });

    test('should validate correct zone for dns_internal', () => {
      const result = validateZoneRequirement('dns_internal', 'app');

      expect(result.valid).toBe(true);
    });

    test('should validate correct zone for dns_external (external zone)', () => {
      const result = validateZoneRequirement('dns_external', 'external');

      expect(result.valid).toBe(true);
    });

    test('should reject wrong zone for dns_external', () => {
      const result = validateZoneRequirement('dns_external', 'dmz');

      expect(result.valid).toBe(false);
      expect(result.required_zone).toBe('external');
      expect(result.error).toContain("Capability 'dns_external' requires zone='external'");
      expect(result.error).toContain("Plugin specifies zone='dmz'");
    });

    test('should reject unknown capability', () => {
      const result = validateZoneRequirement('unknown_capability', 'dmz');

      expect(result.valid).toBe(false);
      expect(result.error).toContain('Unknown capability: unknown_capability');
      expect(result.error).toContain('Supported capabilities');
    });
  });

  describe('getCapabilityDataSchema', () => {
    test('should return data schema for public_web', () => {
      const schema = getCapabilityDataSchema('public_web');

      expect(schema).toEqual({
        server: {
          ip: {
            primary: '$self:container_ip',
          },
          port: 443,
        },
      });
    });

    test('should return data schema for dns_external', () => {
      const schema = getCapabilityDataSchema('dns_external');

      expect(schema).toEqual({
        server: {
          ip: {
            primary: '$self:vps_ip',
          },
          port: 53,
        },
        tsig: {
          key_name: '$self:tsig_key_name',
          algorithm: 'hmac-sha256',
        },
        zone: {
          primary_domain: '$self:primary_domain',
        },
      });
    });

    test('should return data schema for auth', () => {
      const schema = getCapabilityDataSchema('auth');

      expect(schema).toEqual({
        server: {
          ip: {
            primary: '$self:container_ip',
          },
          port: 9000,
        },
        oidc: {
          issuer_url: 'https://auth.$system:primary_domain',
        },
      });
    });

    test('should return cloned schema (not reference)', () => {
      const schema1 = getCapabilityDataSchema('public_web');
      const schema2 = getCapabilityDataSchema('public_web');

      // Modify one schema to test cloning
      // biome-ignore lint/suspicious/noExplicitAny: intentionally mutating to verify independent copies
      (schema1 as any).server.port = 8080;

      // Other schema should be unchanged
      // biome-ignore lint/suspicious/noExplicitAny: accessing mutated property for comparison
      expect((schema2 as any).server.port).toBe(443);
    });

    test('should throw error for unknown capability', () => {
      expect(() => getCapabilityDataSchema('unknown')).toThrow('Unknown capability: unknown');
    });
  });

  describe('Security zone requirements', () => {
    test('home lab public-facing services must be in DMZ', () => {
      expect(WELL_KNOWN_CAPABILITIES.public_web.required_zone).toBe('dmz');
    });

    test('internet-hosted services must be in external zone', () => {
      expect(WELL_KNOWN_CAPABILITIES.dns_external.required_zone).toBe('external');
    });

    test('authentication services must be in secure zone', () => {
      expect(WELL_KNOWN_CAPABILITIES.auth.required_zone).toBe('secure');
      expect(WELL_KNOWN_CAPABILITIES.database.required_zone).toBe('secure');
    });

    test('internal services must be in app zone', () => {
      expect(WELL_KNOWN_CAPABILITIES.dns_internal.required_zone).toBe('app');
    });
  });
});
