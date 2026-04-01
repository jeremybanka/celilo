import { describe, expect, test } from 'vitest';
import {
  validateCapabilityRequirements,
  validateManifest,
  validateVariableSources,
} from './validate';

describe('validateManifest', () => {
  test('should validate minimal valid manifest', () => {
    const yaml = `
id: homebridge
name: Homebridge
version: 1.0.0
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.id).toBe('homebridge');
      expect(result.data.name).toBe('Homebridge');
      expect(result.data.version).toBe('1.0.0');
      expect(result.data.requires.capabilities).toEqual([]);
      expect(result.data.provides.capabilities).toEqual([]);
    }
  });

  test('should validate complete homebridge manifest', () => {
    const yaml = `
id: homebridge
name: Homebridge
version: 1.0.0
description: HomeKit bridge for smart home devices

requires:
  capabilities: []

provides:
  capabilities: []

variables:
  declares:
    - name: container_ip
      type: string
      required: true
      description: IP address for Homebridge container
      source: user
    - name: homebridge_pin
      type: string
      required: true
      description: HomeKit PIN code
      source: user

resources:
  terraform:
    - main.tf.tpl
    - variables.tf.tpl
    - outputs.tf.tpl
  ansible:
    - playbook.yml.tpl
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.id).toBe('homebridge');
      expect(result.data.variables.declares).toHaveLength(2);
      expect(result.data.resources?.terraform).toHaveLength(3);
      expect(result.data.resources?.ansible).toHaveLength(1);
    }
  });

  test('should validate dns-external manifest with capability provider', () => {
    const yaml = `
id: dns-external
name: DNS External (Knot)
version: 1.0.0

requires:
  capabilities: []

provides:
  capabilities:
    - name: dns_external
      version: 1.0.0
      data:
        nameserver: "$self:container_ip"
        zone: "$self:zone"
        api_endpoint: "http://$self:container_ip:8053"

variables:
  declares:
    - name: zone
      type: string
      required: true
      source: user
    - name: container_ip
      type: string
      required: true
      source: user
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.provides.capabilities).toHaveLength(1);
      expect(result.data.provides.capabilities[0]?.name).toBe('dns_external');
      expect(result.data.provides.capabilities[0]?.data).toHaveProperty('nameserver');
    }
  });

  test('should validate caddy manifest with capability consumer', () => {
    const yaml = `
id: caddy
name: Caddy Web Server
version: 1.0.0

requires:
  capabilities:
    - name: dns_external
      version: "^1.0.0"

provides:
  capabilities:
    - name: web
      version: 1.0.0
      data:
        reverse_proxy_host: "$self:container_ip"

variables:
  declares:
    - name: container_ip
      type: string
      required: true
      source: user
  uses:
    - name: dns_nameserver
      source: capability
      from: dns_external.nameserver
    - name: dns_zone
      source: capability
      from: dns_external.zone
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.requires.capabilities).toHaveLength(1);
      expect(result.data.requires.capabilities[0]?.name).toBe('dns_external');
      expect(result.data.variables.uses).toHaveLength(2);
      expect(result.data.variables.uses[0]?.from).toBe('dns_external.nameserver');
    }
  });

  test('should reject empty manifest', () => {
    const result = validateManifest('');

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors[0]?.message).toContain('cannot be empty');
    }
  });

  test('should reject manifest with missing id', () => {
    const yaml = `
name: Test Module
version: 1.0.0
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.some((e) => e.path === 'id')).toBe(true);
    }
  });

  test('should reject manifest with invalid id format', () => {
    const yaml = `
id: Invalid_ID_With_Caps
name: Test Module
version: 1.0.0
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.some((e) => e.path === 'id')).toBe(true);
      expect(result.errors.some((e) => e.message.includes('lowercase'))).toBe(true);
    }
  });

  test('should reject manifest with invalid version format', () => {
    const yaml = `
id: test-module
name: Test Module
version: 1.0
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      const versionError = result.errors.find((e) => e.path === 'version');
      expect(versionError).toBeDefined();
      // Version must match pattern
      expect(versionError?.message).toBeTruthy();
    }
  });

  test('should reject malformed YAML', () => {
    const yaml = `
id: test
name: Test
version: 1.0.0
bad_yaml: [unclosed array
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors[0]?.message).toContain('parse');
    }
  });

  test('should validate manifest with lifecycle hooks', () => {
    const yaml = `
id: test-module
name: Test Module
version: 1.0.0

hooks:
  on_install:
    script: ./scripts/install.sh
    timeout: 300
  on_uninstall:
    script: ./scripts/uninstall.sh
  health_check:
    script: ./scripts/health.sh
    timeout: 60
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.hooks?.on_install?.script).toBe('./scripts/install.sh');
      expect(result.data.hooks?.on_install?.timeout).toBe(300);
      expect(result.data.hooks?.health_check?.script).toBe('./scripts/health.sh');
    }
  });

  test('should validate manifest with build script', () => {
    const yaml = `
id: caddy-custom
name: Custom Caddy Build
version: 1.0.0

build:
  script: ./build.sh
  artifacts:
    - caddy
    - caddy.service
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.build?.script).toBe('./build.sh');
      expect(result.data.build?.artifacts).toHaveLength(2);
    }
  });

  test('should reject build artifacts with absolute paths', () => {
    const yaml = `
id: test-module
name: Test
version: 1.0.0

build:
  script: build.sh
  artifacts:
    - /usr/local/bin/binary
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.errors.some((e) => e.message.includes('Build artifact paths must be relative')),
      ).toBe(true);
    }
  });

  test('should reject build artifacts with tilde paths', () => {
    const yaml = `
id: test-module
name: Test
version: 1.0.0

build:
  script: build.sh
  artifacts:
    - ~/build/binary
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.errors.some((e) => e.message.includes('Build artifact paths must be relative')),
      ).toBe(true);
    }
  });

  test('should reject build artifacts with path traversal (leading ..)', () => {
    const yaml = `
id: test-module
name: Test
version: 1.0.0

build:
  script: build.sh
  artifacts:
    - ../../../etc/passwd
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.some((e) => e.message.includes('path traversal'))).toBe(true);
    }
  });

  test('should reject build artifacts with path traversal (middle ..)', () => {
    const yaml = `
id: test-module
name: Test
version: 1.0.0

build:
  script: build.sh
  artifacts:
    - build/../../../etc/passwd
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.some((e) => e.message.includes('path traversal'))).toBe(true);
    }
  });

  test('should reject build artifacts with leading ./', () => {
    const yaml = `
id: test-module
name: Test
version: 1.0.0

build:
  script: build.sh
  artifacts:
    - ./build/binary
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.errors.some((e) => e.message.includes('Build artifact paths must be relative')),
      ).toBe(true);
    }
  });

  test('should reject build artifacts with backslashes', () => {
    const yaml = `
id: test-module
name: Test
version: 1.0.0

build:
  script: build.sh
  artifacts:
    - build\\\\binary
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.some((e) => e.message.includes('backslashes'))).toBe(true);
    }
  });

  test('should accept valid relative build artifact paths', () => {
    const yaml = `
id: test-module
name: Test
version: 1.0.0

build:
  script: build.sh
  artifacts:
    - build/binary
    - output/compiled.bin
    - dist/package.tar.gz
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.build?.artifacts).toEqual([
        'build/binary',
        'output/compiled.bin',
        'dist/package.tar.gz',
      ]);
    }
  });

  test('should validate manifest with VM resource recommendations', () => {
    const yaml = `
id: grafana
name: Grafana
version: 1.0.0

resources:
  machine:
    cpu: 2
    memory: 2048
    disk: 20
    storage: local-lvm
    zone: app
  terraform:
    - main.tf
  ansible:
    - playbook.yml
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.resources?.machine?.cpu).toBe(2);
      expect(result.data.resources?.machine?.memory).toBe(2048);
      expect(result.data.resources?.machine?.disk).toBe(20);
      expect(result.data.resources?.machine?.storage).toBe('local-lvm');
      expect(result.data.resources?.machine?.zone).toBe('app');
    }
  });

  test('should validate manifest with minimal VM resources', () => {
    const yaml = `
id: simple-service
name: Simple Service
version: 1.0.0

resources:
  machine:
    zone: dmz
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.resources?.machine?.zone).toBe('dmz');
      expect(result.data.resources?.machine?.cpu).toBeUndefined();
      expect(result.data.resources?.machine?.memory).toBeUndefined();
    }
  });

  test('should reject negative CPU value', () => {
    const yaml = `
id: bad-module
name: Bad Module
version: 1.0.0

resources:
  machine:
    cpu: -2
    zone: app
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors[0]?.message).toContain('greater than 0');
    }
  });

  test('should reject negative memory value', () => {
    const yaml = `
id: bad-module
name: Bad Module
version: 1.0.0

resources:
  machine:
    memory: -1024
    zone: app
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors[0]?.message).toContain('greater than 0');
    }
  });

  test('should reject invalid zone value', () => {
    const yaml = `
id: bad-module
name: Bad Module
version: 1.0.0

resources:
  machine:
    zone: invalid
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors[0]?.message).toContain('Invalid enum value');
    }
  });

  test('should reject non-integer CPU value', () => {
    const yaml = `
id: bad-module
name: Bad Module
version: 1.0.0

resources:
  machine:
    cpu: 2.5
    zone: app
`;

    const result = validateManifest(yaml);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors[0]?.message).toContain('integer');
    }
  });
});

describe('validateCapabilityRequirements', () => {
  test('should pass when all required capabilities are available', () => {
    const manifest = {
      id: 'caddy',
      name: 'Caddy',
      version: '1.0.0',
      requires: {
        capabilities: [{ name: 'dns_external', version: '^1.0.0' }],
      },
      provides: { capabilities: [] },
      variables: { declares: [], uses: [] },
    };

    const result = validateCapabilityRequirements(manifest, ['dns_external', 'idp']);

    expect(result).toBeNull();
  });

  test('should fail when required capability is missing', () => {
    const manifest = {
      id: 'caddy',
      name: 'Caddy',
      version: '1.0.0',
      requires: {
        capabilities: [
          { name: 'dns_external', version: '^1.0.0' },
          { name: 'idp', version: '^1.0.0' },
        ],
      },
      provides: { capabilities: [] },
      variables: { declares: [], uses: [] },
    };

    const result = validateCapabilityRequirements(manifest, ['dns_external']);

    expect(result).not.toBeNull();
    if (result) {
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]?.message).toContain('idp');
    }
  });

  test('should pass when no capabilities required', () => {
    const manifest = {
      id: 'homebridge',
      name: 'Homebridge',
      version: '1.0.0',
      requires: { capabilities: [] },
      provides: { capabilities: [] },
      variables: { declares: [], uses: [] },
    };

    const result = validateCapabilityRequirements(manifest, []);

    expect(result).toBeNull();
  });
});

describe('validateVariableSources', () => {
  test('should pass when capability variables reference required capabilities', () => {
    const manifest = {
      id: 'caddy',
      name: 'Caddy',
      version: '1.0.0',
      requires: {
        capabilities: [{ name: 'dns_external', version: '^1.0.0' }],
      },
      provides: { capabilities: [] },
      variables: {
        declares: [],
        uses: [
          {
            name: 'dns_nameserver',
            source: 'capability' as const,
            from: 'dns_external.nameserver',
          },
          { name: 'dns_zone', source: 'capability' as const, from: 'dns_external.zone' },
        ],
      },
    };

    const result = validateVariableSources(manifest);

    expect(result).toBeNull();
  });

  test('should fail when capability variable references unrequired capability', () => {
    const manifest = {
      id: 'caddy',
      name: 'Caddy',
      version: '1.0.0',
      requires: { capabilities: [] },
      provides: { capabilities: [] },
      variables: {
        declares: [],
        uses: [
          {
            name: 'dns_nameserver',
            source: 'capability' as const,
            from: 'dns_external.nameserver',
          },
        ],
      },
    };

    const result = validateVariableSources(manifest);

    expect(result).not.toBeNull();
    if (result) {
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]?.message).toContain('does not require it');
    }
  });

  test('should fail when capability variable has invalid reference format', () => {
    const manifest = {
      id: 'test',
      name: 'Test',
      version: '1.0.0',
      requires: { capabilities: [] },
      provides: { capabilities: [] },
      variables: {
        declares: [],
        uses: [{ name: 'bad_var', source: 'capability' as const, from: '' }],
      },
    };

    const result = validateVariableSources(manifest);

    expect(result).not.toBeNull();
    if (result) {
      expect(result.errors[0]?.message).toContain('invalid capability reference');
    }
  });

  test('should pass when no variables use capabilities', () => {
    const manifest = {
      id: 'homebridge',
      name: 'Homebridge',
      version: '1.0.0',
      requires: { capabilities: [] },
      provides: { capabilities: [] },
      variables: {
        declares: [
          {
            name: 'container_ip',
            type: 'string' as const,
            required: true,
            source: 'user' as const,
          },
        ],
        uses: [],
      },
    };

    const result = validateVariableSources(manifest);

    expect(result).toBeNull();
  });
});

describe('secret generate field', () => {
  test('should parse secrets with generate config', () => {
    const yaml = `
id: test-secrets
name: Test Secrets
version: 1.0.0

secrets:
  declares:
    - name: auto_secret
      type: string
      required: true
      description: "Auto-generated secret"
      generate:
        method: random
        length: 50
        encoding: base64
    - name: user_secret
      type: string
      required: true
      description: "User-provided secret"
`;

    const result = validateManifest(yaml);
    expect(result.success).toBe(true);
    if (result.success) {
      const secrets = result.data.secrets?.declares;
      if (!secrets) throw new Error('secrets.declares should exist');
      expect(secrets).toHaveLength(2);

      const autoSecret = secrets.find((s) => s.name === 'auto_secret');
      expect(autoSecret?.generate).toBeDefined();
      expect(autoSecret?.generate?.method).toBe('random');
      expect(autoSecret?.generate?.length).toBe(50);
      expect(autoSecret?.generate?.encoding).toBe('base64');

      const userSecret = secrets.find((s) => s.name === 'user_secret');
      expect(userSecret?.generate).toBeUndefined();
    }
  });

  test('should use defaults for generate fields', () => {
    const yaml = `
id: test-defaults
name: Test Defaults
version: 1.0.0

secrets:
  declares:
    - name: minimal_generate
      type: string
      required: true
      generate: {}
`;

    const result = validateManifest(yaml);
    expect(result.success).toBe(true);
    if (result.success) {
      const declares = result.data.secrets?.declares;
      if (!declares) throw new Error('secrets.declares should exist');
      const secret = declares[0];
      expect(secret.generate).toBeDefined();
      expect(secret.generate?.method).toBe('random');
      expect(secret.generate?.length).toBe(32);
      expect(secret.generate?.encoding).toBe('base64');
    }
  });

  test('should reject invalid generate encoding', () => {
    const yaml = `
id: test-invalid
name: Test Invalid
version: 1.0.0

secrets:
  declares:
    - name: bad_secret
      type: string
      required: true
      generate:
        encoding: sha256
`;

    const result = validateManifest(yaml);
    expect(result.success).toBe(false);
  });
});
