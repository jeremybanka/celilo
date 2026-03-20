import { describe, expect, test } from 'bun:test';
import type { Machine } from '@/types/infrastructure';
import {
  extractMachineProperties,
  extractProxmoxProperties,
  extractTerraformProperties,
} from './property-extractor';

describe('extractMachineProperties', () => {
  test('extracts properties from machine record', () => {
    const machine: Machine = {
      id: 'machine-123',
      hostname: 'dns-ext',
      ipAddress: '203.0.113.42',
      sshUser: 'root',
      sshPrivateKeyEncrypted: 'encrypted-key',
      hardware: JSON.stringify({ cpu_cores: 2, memory_mb: 2048, disk_gb: 20 }),
      osInfo: JSON.stringify({ name: 'Ubuntu', version: '22.04' }),
      zone: 'external',
      status: 'active',
      assignedPluginIds: JSON.stringify([]),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const properties = extractMachineProperties(machine);

    expect(properties).toEqual({
      'ip.primary': '203.0.113.42',
      hostname: 'dns-ext',
      id: 'machine-123',
    });
  });

  test('translates from camelCase to dot notation', () => {
    const machine: Machine = {
      id: 'machine-456',
      hostname: 'test-host',
      ipAddress: '192.168.1.100', // camelCase in code
      sshUser: 'ubuntu',
      sshPrivateKeyEncrypted: 'encrypted',
      hardware: '{}',
      osInfo: '{}',
      zone: 'internal',
      status: 'active',
      assignedPluginIds: '[]',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const properties = extractMachineProperties(machine);

    // Verify camelCase → dot notation translation
    expect(properties['ip.primary']).toBe('192.168.1.100');
    expect(properties.ipAddress).toBeUndefined(); // Should not have camelCase key
  });
});

describe('extractProxmoxProperties', () => {
  test('extracts properties from IPAM allocation', () => {
    const properties = extractProxmoxProperties(100, '10.0.10.5', 'homebridge');

    expect(properties).toEqual({
      'ip.primary': '10.0.10.5',
      hostname: 'homebridge',
      id: '100',
    });
  });

  test('converts vmid number to string', () => {
    const properties = extractProxmoxProperties(12345, '10.0.20.15', 'caddy');

    expect(properties.id).toBe('12345');
    expect(typeof properties.id).toBe('string');
  });

  test('uses container IP as primary IP', () => {
    const properties = extractProxmoxProperties(100, '10.0.10.5', 'test');

    // Container IP (from IPAM) becomes the primary IP
    expect(properties['ip.primary']).toBe('10.0.10.5');
  });
});

describe('extractTerraformProperties', () => {
  test('extracts properties from unwrapped Terraform output', () => {
    const terraformOutputs = {
      droplet_ip: '203.0.113.42',
      droplet_id: '123456789',
    };

    const properties = extractTerraformProperties(terraformOutputs, 'dns-external');

    expect(properties).toEqual({
      'ip.primary': '203.0.113.42',
      hostname: 'dns-external',
      id: '123456789',
    });
  });

  test('extracts properties from wrapped Terraform output format', () => {
    // Terraform output -json format wraps values in objects
    const terraformOutputs = {
      droplet_ip: {
        value: '198.51.100.50',
        type: 'string',
        sensitive: false,
      },
      droplet_id: {
        value: '987654321',
        type: 'string',
        sensitive: false,
      },
    };

    const properties = extractTerraformProperties(terraformOutputs, 'web-server');

    expect(properties).toEqual({
      'ip.primary': '198.51.100.50',
      hostname: 'web-server',
      id: '987654321',
    });
  });

  test('handles numeric droplet ID', () => {
    const terraformOutputs = {
      droplet_ip: '203.0.113.42',
      droplet_id: {
        value: 123456789, // Number instead of string
        type: 'number',
        sensitive: false,
      },
    };

    const properties = extractTerraformProperties(terraformOutputs, 'test');

    expect(properties.id).toBe('123456789');
    expect(typeof properties.id).toBe('string');
  });

  test('throws on missing droplet_ip', () => {
    const terraformOutputs = {
      droplet_id: '123456789',
      // droplet_ip missing
    };

    expect(() => extractTerraformProperties(terraformOutputs, 'test')).toThrow(
      'Missing required Terraform outputs',
    );
  });

  test('throws on missing droplet_id', () => {
    const terraformOutputs = {
      droplet_ip: '203.0.113.42',
      // droplet_id missing
    };

    expect(() => extractTerraformProperties(terraformOutputs, 'test')).toThrow(
      'Missing required Terraform outputs',
    );
  });

  test('throws on invalid output format', () => {
    const terraformOutputs = {
      droplet_ip: { invalid: 'format' }, // Missing 'value' key
      droplet_id: '123456789',
    };

    expect(() => extractTerraformProperties(terraformOutputs, 'test')).toThrow(
      'Invalid Terraform output format',
    );
  });
});
