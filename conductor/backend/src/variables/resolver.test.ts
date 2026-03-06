import { describe, expect, test } from 'vitest';
import { resolveTemplate, resolveVariable } from './resolver';
import type { ResolutionContext, VariableReference } from './types';

const createContext = (overrides?: Partial<ResolutionContext>): ResolutionContext => ({
  pluginId: 'test-plugin',
  selfConfig: {
    container_ip: '192.168.0.50',
    hostname: 'homebridge',
    cores: '2',
  },
  systemConfig: {
    'management.ip': '192.168.0.10',
    'network.domain': 'homelab.local',
  },
  secrets: {
    api_key: 'secret123',
    db_password: 'pass456',
  },
  capabilities: {
    dns_external: {
      nameserver: 'ns1.example.com',
      zone: 'example.com',
      config: {
        port: 53,
      },
    },
    idp: {
      issuer: 'https://auth.example.com',
    },
  },
  ...overrides,
});

describe('resolveVariable', () => {
  test('should resolve self variable', () => {
    const variable: VariableReference = {
      type: 'self',
      path: 'container_ip',
      raw: '$self:container_ip',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value).toBe('192.168.0.50');
    }
  });

  test('should resolve system variable', () => {
    const variable: VariableReference = {
      type: 'system',
      path: 'management.ip',
      raw: '$system:management.ip',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value).toBe('192.168.0.10');
    }
  });

  test('should resolve secret variable', () => {
    const variable: VariableReference = {
      type: 'secret',
      path: 'api_key',
      raw: '$secret:api_key',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value).toBe('secret123');
    }
  });

  test('should resolve capability variable', () => {
    const variable: VariableReference = {
      type: 'capability',
      path: 'dns_external.nameserver',
      raw: '$capability:dns_external.nameserver',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value).toBe('ns1.example.com');
    }
  });

  test('should resolve nested capability variable', () => {
    const variable: VariableReference = {
      type: 'capability',
      path: 'dns_external.config.port',
      raw: '$capability:dns_external.config.port',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value).toBe('53');
    }
  });

  test('should return error for missing self variable', () => {
    const variable: VariableReference = {
      type: 'self',
      path: 'missing_var',
      raw: '$self:missing_var',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('not found in plugin configuration');
    }
  });

  test('should return error for missing system variable', () => {
    const variable: VariableReference = {
      type: 'system',
      path: 'missing.var',
      raw: '$system:missing.var',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('not found');
    }
  });

  test('should return error for missing secret', () => {
    const variable: VariableReference = {
      type: 'secret',
      path: 'missing_secret',
      raw: '$secret:missing_secret',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('not found');
    }
  });

  test('should return error for missing capability', () => {
    const variable: VariableReference = {
      type: 'capability',
      path: 'missing_capability.value',
      raw: '$capability:missing_capability.value',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('not found or not registered');
    }
  });

  test('should return error for capability variable without path', () => {
    const variable: VariableReference = {
      type: 'capability',
      path: 'dns_external',
      raw: '$capability:dns_external',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('must specify data path');
    }
  });

  test('should return error for missing capability data path', () => {
    const variable: VariableReference = {
      type: 'capability',
      path: 'dns_external.missing_field',
      raw: '$capability:dns_external.missing_field',
    };
    const context = createContext();

    const result = resolveVariable(variable, context);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('not found in');
    }
  });
});

describe('resolveTemplate', () => {
  test('should resolve template with single variable', () => {
    const template = 'ip: $self:container_ip';
    const context = createContext();

    const result = resolveTemplate(template, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toBe('ip: 192.168.0.50');
    }
  });

  test('should resolve template with multiple variables', () => {
    const template = `
hostname: $self:hostname
ip: $self:container_ip
domain: $system:network.domain
`;
    const context = createContext();

    const result = resolveTemplate(template, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain('hostname: homebridge');
      expect(result.content).toContain('ip: 192.168.0.50');
      expect(result.content).toContain('domain: homelab.local');
    }
  });

  test('should resolve template with mixed variable types', () => {
    const template = `
container_ip: $self:container_ip
management_ip: $system:management.ip
dns_server: $capability:dns_external.nameserver
api_key: $secret:api_key
`;
    const context = createContext();

    const result = resolveTemplate(template, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain('container_ip: 192.168.0.50');
      expect(result.content).toContain('management_ip: 192.168.0.10');
      expect(result.content).toContain('dns_server: ns1.example.com');
      expect(result.content).toContain('api_key: secret123');
    }
  });

  test('should resolve template with variables in complex structure', () => {
    const template = `
resource "proxmox_lxc" "container" {
  hostname = "$self:hostname"
  cores    = $self:cores
  network {
    ip = "$self:container_ip/24"
    gateway = "$system:management.ip"
  }
  environment = {
    DNS_SERVER = "$capability:dns_external.nameserver"
    API_KEY = "$secret:api_key"
  }
}
`;
    const context = createContext();

    const result = resolveTemplate(template, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain('hostname = "homebridge"');
      expect(result.content).toContain('cores    = 2');
      expect(result.content).toContain('ip = "192.168.0.50/24"');
      expect(result.content).toContain('gateway = "192.168.0.10"');
      expect(result.content).toContain('DNS_SERVER = "ns1.example.com"');
      expect(result.content).toContain('API_KEY = "secret123"');
    }
  });

  test('should return template unchanged if no variables', () => {
    const template = 'no variables here';
    const context = createContext();

    const result = resolveTemplate(template, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toBe(template);
    }
  });

  test('should return errors for missing variables', () => {
    const template = `
ip: $self:container_ip
missing: $self:missing_var
another_missing: $secret:missing_secret
`;
    const context = createContext();

    const result = resolveTemplate(template, context);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors).toHaveLength(2);
      expect(result.errors[0]?.variable).toBe('$self:missing_var');
      expect(result.errors[1]?.variable).toBe('$secret:missing_secret');
    }
  });

  test('should handle repeated variables', () => {
    const template = `
ip1: $self:container_ip
ip2: $self:container_ip
ip3: $self:container_ip
`;
    const context = createContext();

    const result = resolveTemplate(template, context);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain('ip1: 192.168.0.50');
      expect(result.content).toContain('ip2: 192.168.0.50');
      expect(result.content).toContain('ip3: 192.168.0.50');
      expect(result.content).not.toContain('$self:container_ip');
    }
  });
});
