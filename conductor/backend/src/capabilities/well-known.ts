/**
 * Well-Known Capabilities Registry
 * Defines standardized capabilities with predefined hostnames, zones, and schemas
 * Phase 0: Hardcoded registry (extensibility deferred to Phase 1)
 */

/**
 * Network zones define security boundaries and deployment locations
 *
 * Home Lab Zones (VLAN-based):
 * - dmz: Public-facing services in home lab (VLAN 10, e.g., 10.0.10.0/24)
 * - app: Internal services in home lab (VLAN 20, e.g., 10.0.20.0/24)
 * - secure: Auth/DB in home lab (VLAN 30, e.g., 10.0.30.0/24)
 *
 * External Zone (Cloud/VPS):
 * - external: Services hosted outside home network (no VLAN, e.g., VPS on internet)
 */
export type NetworkZone = 'dmz' | 'app' | 'secure' | 'external';

export interface WellKnownCapability {
  canonical_hostname: string;
  required_zone: NetworkZone;
  zone_enforced: boolean; // Always true for Phase 0
  data_schema: Record<string, unknown>;
}

/**
 * Registry of well-known capabilities
 * These capabilities have standardized contracts enforced by Conductor
 */
export const WELL_KNOWN_CAPABILITIES: Record<string, WellKnownCapability> = {
  /**
   * public_web - Public-facing web server
   * Example: Caddy reverse proxy
   * Security: MUST be in DMZ zone (internet-facing)
   */
  public_web: {
    canonical_hostname: 'www',
    required_zone: 'dmz',
    zone_enforced: true,
    data_schema: {
      server: {
        ip: {
          primary: '$self:container_ip',
        },
        port: 443,
      },
    },
  },

  /**
   * dns_external - External authoritative DNS server
   * Example: Knot DNS on VPS with public IP
   * Security: MUST be in external zone (internet-hosted, not in home lab)
   */
  dns_external: {
    canonical_hostname: 'dns-ext',
    required_zone: 'external',
    zone_enforced: true,
    data_schema: {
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
    },
  },

  /**
   * dns_internal - Internal DNS resolver
   * Example: Unbound recursive resolver for LAN
   * Security: App zone (not public, but accessible to all internal services)
   */
  dns_internal: {
    canonical_hostname: 'dns-int',
    required_zone: 'app',
    zone_enforced: true,
    data_schema: {
      server: {
        ip: {
          primary: '$self:container_ip',
        },
        port: 53,
      },
    },
  },

  /**
   * auth - Authentication/Identity Provider
   * Example: Authentik, Keycloak
   * Security: MUST be in secure zone (handles authentication)
   */
  auth: {
    canonical_hostname: 'auth',
    required_zone: 'secure',
    zone_enforced: true,
    data_schema: {
      server: {
        ip: {
          primary: '$self:container_ip',
        },
        port: 9000,
      },
      oidc: {
        issuer_url: 'https://auth.$system:primary_domain',
      },
    },
  },

  /**
   * database - Database server
   * Example: PostgreSQL, MySQL, MongoDB
   * Security: Recommended secure zone (sensitive data)
   */
  database: {
    canonical_hostname: 'db',
    required_zone: 'secure',
    zone_enforced: true,
    data_schema: {
      server: {
        ip: {
          primary: '$self:container_ip',
        },
        port: '$self:port', // Database-specific port
      },
      connection: {
        host: '$self:container_ip',
        port: '$self:port',
        name: '$self:database_name',
      },
    },
  },
};

/**
 * Check if a capability name is well-known
 */
export function isWellKnown(capabilityName: string): boolean {
  return capabilityName in WELL_KNOWN_CAPABILITIES;
}

/**
 * Get well-known capability metadata
 * Throws error if capability is not well-known
 */
export function getWellKnownCapability(capabilityName: string): WellKnownCapability {
  if (!isWellKnown(capabilityName)) {
    throw new Error(
      `Unknown capability: ${capabilityName}. Supported capabilities: ${getSupportedCapabilities().join(', ')}`,
    );
  }
  return WELL_KNOWN_CAPABILITIES[capabilityName];
}

/**
 * Get list of all supported capability names
 */
export function getSupportedCapabilities(): string[] {
  return Object.keys(WELL_KNOWN_CAPABILITIES);
}

/**
 * Validation result for zone requirements
 */
export interface ZoneValidationResult {
  valid: boolean;
  error?: string;
  required_zone?: NetworkZone;
}

/**
 * Validate that plugin zone matches capability requirement
 * Returns validation result with error message if mismatch
 */
export function validateZoneRequirement(
  capabilityName: string,
  pluginZone: NetworkZone,
): ZoneValidationResult {
  if (!isWellKnown(capabilityName)) {
    return {
      valid: false,
      error: `Unknown capability: ${capabilityName}. Supported capabilities: ${getSupportedCapabilities().join(', ')}`,
    };
  }

  const capability = WELL_KNOWN_CAPABILITIES[capabilityName];

  if (capability.zone_enforced && pluginZone !== capability.required_zone) {
    return {
      valid: false,
      required_zone: capability.required_zone,
      error: `Capability '${capabilityName}' requires zone='${capability.required_zone}' (security requirement). Plugin specifies zone='${pluginZone}'.`,
    };
  }

  return { valid: true };
}

/**
 * Get capability data schema with variables resolved
 * Note: This returns the template schema - actual variable resolution happens during generation
 */
export function getCapabilityDataSchema(capabilityName: string): Record<string, unknown> {
  const capability = getWellKnownCapability(capabilityName);
  return structuredClone(capability.data_schema);
}
