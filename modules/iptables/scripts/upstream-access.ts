import { parseIpv4, subnetContains } from '@celilo/capabilities';

export interface UpstreamAccessRule {
  source: string;
  destination: string;
  protocol: 'TCP' | 'UDP';
  port: number;
  description?: string;
}

interface ParsedCidr {
  value: string;
  address: string;
  prefix: number;
}

function parseCidr(raw: unknown, field: string): ParsedCidr {
  if (typeof raw !== 'string') {
    throw new Error(`${field} must be an IPv4 CIDR`);
  }
  const parts = raw.split('/');
  const prefix = Number(parts[1]);
  if (
    parts.length !== 2 ||
    parseIpv4(parts[0]) === null ||
    !/^\d{1,2}$/.test(parts[1]) ||
    !Number.isInteger(prefix) ||
    prefix < 0 ||
    prefix > 32
  ) {
    throw new Error(`${field} must be an IPv4 CIDR, got ${JSON.stringify(raw)}`);
  }
  return { value: raw, address: parts[0], prefix };
}

function parseRule(raw: unknown, index: number): UpstreamAccessRule {
  const context = `upstream_access_rules[${index}]`;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${context} must be an object`);
  }
  const record = raw as Record<string, unknown>;
  const allowedKeys = new Set(['source', 'destination', 'protocol', 'port', 'description']);
  const unknownKeys = Object.keys(record).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(`${context} has unknown field(s): ${unknownKeys.join(', ')}`);
  }

  const source = parseCidr(record.source, `${context}.source`).value;
  const destination = parseCidr(record.destination, `${context}.destination`).value;
  const protocol = typeof record.protocol === 'string' ? record.protocol.toUpperCase() : '';
  if (protocol !== 'TCP' && protocol !== 'UDP') {
    throw new Error(`${context}.protocol must be TCP or UDP`);
  }
  if (
    typeof record.port !== 'number' ||
    !Number.isInteger(record.port) ||
    record.port < 1 ||
    record.port > 65535
  ) {
    throw new Error(`${context}.port must be an integer from 1 to 65535`);
  }
  if (record.description !== undefined && typeof record.description !== 'string') {
    throw new Error(`${context}.description must be a string when provided`);
  }

  return {
    source,
    destination,
    protocol,
    port: record.port,
    ...(record.description === undefined ? {} : { description: record.description }),
  };
}

/** Parse the operator-facing JSON config without allowing stringly or partial rules. */
export function parseUpstreamAccessRules(raw: unknown): UpstreamAccessRule[] {
  if (raw === undefined || raw === null || raw === '') return [];
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error('upstream_access_rules must be a JSON array');
    }
  }
  if (!Array.isArray(value)) throw new Error('upstream_access_rules must be an array');
  return value.map(parseRule);
}

function cidrIsContainedBy(child: string, parent: string): boolean {
  const parsedChild = parseCidr(child, 'child CIDR');
  const parsedParent = parseCidr(parent, 'parent CIDR');
  return (
    parsedChild.prefix >= parsedParent.prefix &&
    subnetContains(parsedParent.value, parsedChild.address)
  );
}

/**
 * Constrain exceptions to the boundary they name: a known Celilo-managed source
 * may reach only the declared upstream transit network. This deliberately is
 * not an arbitrary ACL surface.
 */
export function validateUpstreamAccessPolicy(
  rules: readonly UpstreamAccessRule[],
  upstreamSubnet: string | undefined,
  knownSourceSubnets: readonly string[],
): void {
  if (rules.length === 0) return;
  if (!upstreamSubnet) {
    throw new Error('upstream_access_rules require a declared upstream subnet');
  }
  for (const [index, rule] of rules.entries()) {
    if (!cidrIsContainedBy(rule.destination, upstreamSubnet)) {
      throw new Error(
        `upstream_access_rules[${index}].destination ${rule.destination} is outside declared upstream subnet ${upstreamSubnet}`,
      );
    }
    if (!knownSourceSubnets.some((subnet) => cidrIsContainedBy(rule.source, subnet))) {
      throw new Error(
        `upstream_access_rules[${index}].source ${rule.source} is outside every Celilo-managed downstream subnet`,
      );
    }
  }
}
