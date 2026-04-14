/**
 * Validator Tests
 */

import { describe, expect, test } from 'bun:test';
import {
  validateDomain,
  validateEmail,
  validateIpAddress,
  validateIpAddressList,
  validateProxmoxUrl,
  validateRequired,
  validateRequiredNoDefault,
  validateSubnet,
} from './validators';

describe('validateProxmoxUrl', () => {
  test('accepts valid HTTPS URL with port', () => {
    expect(validateProxmoxUrl('https://proxmox.example.com:8006')).toBeUndefined();
    expect(validateProxmoxUrl('https://192.168.1.100:8006')).toBeUndefined();
  });

  test('rejects non-HTTPS URLs', () => {
    expect(validateProxmoxUrl('http://proxmox.example.com:8006')).toBe(
      'URL must start with https://',
    );
  });

  test('rejects URLs without port', () => {
    expect(validateProxmoxUrl('https://proxmox.example.com')).toBe(
      'URL must include port (e.g., :8006)',
    );
  });

  test('allows undefined (for default values)', () => {
    expect(validateProxmoxUrl(undefined)).toBeUndefined();
  });

  test('rejects empty input', () => {
    expect(validateProxmoxUrl('')).toBe('URL is required');
    expect(validateProxmoxUrl('   ')).toBe('URL is required');
  });

  test('rejects invalid URLs', () => {
    expect(validateProxmoxUrl('https://:8006')).toBe('Invalid URL format');
    expect(validateProxmoxUrl('not-a-url')).toBe('URL must start with https://');
  });
});

describe('validateSubnet', () => {
  test('accepts valid CIDR notation', () => {
    expect(validateSubnet('10.0.10.0/24')).toBeUndefined();
    expect(validateSubnet('192.168.1.0/16')).toBeUndefined();
    expect(validateSubnet('172.16.0.0/12')).toBeUndefined();
  });

  test('rejects invalid CIDR format', () => {
    expect(validateSubnet('10.0.10.0')).toBe('Subnet must be in CIDR format (e.g., 10.0.10.0/24)');
    expect(validateSubnet('10.0.10/24')).toBe('Subnet must be in CIDR format (e.g., 10.0.10.0/24)');
  });

  test('rejects invalid IP octets', () => {
    expect(validateSubnet('256.0.10.0/24')).toBe('Invalid IP address (octets must be 0-255)');
    expect(validateSubnet('10.300.10.0/24')).toBe('Invalid IP address (octets must be 0-255)');
  });

  test('rejects invalid prefix', () => {
    expect(validateSubnet('10.0.10.0/33')).toBe('Invalid prefix length (must be 0-32)');
    expect(validateSubnet('10.0.10.0/-1')).toBe('Invalid prefix length (must be 0-32)');
  });

  test('allows undefined (for default values)', () => {
    expect(validateSubnet(undefined)).toBeUndefined();
  });

  test('rejects empty input', () => {
    expect(validateSubnet('')).toBe('Subnet is required');
  });
});

describe('validateDomain', () => {
  test('accepts valid domains', () => {
    expect(validateDomain('homelab.local')).toBeUndefined();
    expect(validateDomain('example.com')).toBeUndefined();
    expect(validateDomain('sub.domain.co.uk')).toBeUndefined();
  });

  test('rejects invalid domain format', () => {
    expect(validateDomain('not-a-domain')).toBe('Invalid domain format (e.g., homelab.local)');
    expect(validateDomain('.example.com')).toBe('Invalid domain format (e.g., homelab.local)');
    expect(validateDomain('example..com')).toBe('Invalid domain format (e.g., homelab.local)');
  });

  test('allows undefined (for default values)', () => {
    expect(validateDomain(undefined)).toBeUndefined();
  });

  test('rejects empty input', () => {
    expect(validateDomain('')).toBe('Domain is required');
  });
});

describe('validateEmail', () => {
  test('accepts valid emails', () => {
    expect(validateEmail('admin@example.com')).toBeUndefined();
    expect(validateEmail('user.name@domain.co.uk')).toBeUndefined();
  });

  test('rejects invalid email format', () => {
    expect(validateEmail('not-an-email')).toBe('Invalid email format');
    expect(validateEmail('@example.com')).toBe('Invalid email format');
    expect(validateEmail('user@')).toBe('Invalid email format');
  });

  test('allows undefined (for default values)', () => {
    expect(validateEmail(undefined)).toBeUndefined();
  });

  test('rejects empty input', () => {
    expect(validateEmail('')).toBe('Email is required');
  });
});

describe('validateIpAddress', () => {
  test('accepts valid IP addresses', () => {
    expect(validateIpAddress('1.1.1.1')).toBeUndefined();
    expect(validateIpAddress('192.168.1.100')).toBeUndefined();
    expect(validateIpAddress('10.0.0.1')).toBeUndefined();
  });

  test('rejects invalid IP format', () => {
    expect(validateIpAddress('not-an-ip')).toBe('Invalid IP format (e.g., 1.1.1.1)');
    expect(validateIpAddress('192.168.1')).toBe('Invalid IP format (e.g., 1.1.1.1)');
  });

  test('rejects invalid octets', () => {
    expect(validateIpAddress('256.1.1.1')).toBe('Invalid IP address (octets must be 0-255)');
    expect(validateIpAddress('192.168.1.300')).toBe('Invalid IP address (octets must be 0-255)');
  });

  test('allows undefined (for default values)', () => {
    expect(validateIpAddress(undefined)).toBeUndefined();
  });

  test('rejects empty input', () => {
    expect(validateIpAddress('')).toBe('IP address is required');
  });
});

describe('validateRequired', () => {
  test('accepts non-empty strings', () => {
    const validator = validateRequired('Test field');
    expect(validator('value')).toBeUndefined();
    expect(validator('  text  ')).toBeUndefined();
  });

  test('allows undefined (for default values)', () => {
    const validator = validateRequired('Test field');
    expect(validator(undefined)).toBeUndefined();
  });

  test('rejects empty strings', () => {
    const validator = validateRequired('Test field');
    expect(validator('')).toBe('Test field is required');
    expect(validator('   ')).toBe('Test field is required');
  });

  test('uses custom field name in error message', () => {
    const validator = validateRequired('Custom field');
    expect(validator('')).toBe('Custom field is required');
  });
});

describe('validateRequiredNoDefault', () => {
  test('accepts non-empty strings', () => {
    const validator = validateRequiredNoDefault('Password');
    expect(validator('value')).toBeUndefined();
    expect(validator('  text  ')).toBeUndefined();
  });

  test('rejects undefined (no default values)', () => {
    const validator = validateRequiredNoDefault('Password');
    expect(validator(undefined)).toBe('Password is required');
  });

  test('rejects empty strings', () => {
    const validator = validateRequiredNoDefault('Password');
    expect(validator('')).toBe('Password is required');
    expect(validator('   ')).toBe('Password is required');
  });

  test('uses custom field name in error message', () => {
    const validator = validateRequiredNoDefault('Custom password');
    expect(validator('')).toBe('Custom password is required');
  });
});

describe('validateIpAddressList', () => {
  test('accepts single IP address', () => {
    expect(validateIpAddressList('1.1.1.1')).toBeUndefined();
    expect(validateIpAddressList('192.168.1.100')).toBeUndefined();
  });

  test('accepts space-separated IP addresses', () => {
    expect(validateIpAddressList('8.8.8.8 1.1.1.1')).toBeUndefined();
    expect(validateIpAddressList('192.168.0.1 10.0.0.1 1.1.1.1')).toBeUndefined();
  });

  test('accepts multiple spaces between IPs', () => {
    expect(validateIpAddressList('8.8.8.8  1.1.1.1')).toBeUndefined();
    expect(validateIpAddressList('1.1.1.1   8.8.8.8   1.0.0.1')).toBeUndefined();
  });

  test('rejects comma-separated IPs', () => {
    expect(validateIpAddressList('1.1.1.1,8.8.8.8')).toContain('Invalid IP address');
  });

  test('rejects invalid IP in list', () => {
    expect(validateIpAddressList('8.8.8.8 999.999.999.999')).toContain(
      "Invalid IP address '999.999.999.999'",
    );
    expect(validateIpAddressList('192.168.0.1 not-an-ip')).toContain(
      "Invalid IP address 'not-an-ip'",
    );
  });

  test('allows undefined (for default values)', () => {
    expect(validateIpAddressList(undefined)).toBeUndefined();
  });

  test('rejects empty input', () => {
    expect(validateIpAddressList('')).toBe('At least one IP address is required');
    expect(validateIpAddressList('   ')).toBe('At least one IP address is required');
  });
});
