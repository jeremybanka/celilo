/**
 * Input Validators
 * Validation functions for interactive prompts
 */

/**
 * Validate URL format (must start with https:// and include port)
 */
export function validateProxmoxUrl(value: string | undefined): string | Error | undefined {
  // Allow undefined (default will be used)
  if (value === undefined) {
    return;
  }

  if (!value.trim()) {
    return 'URL is required';
  }

  if (!value.startsWith('https://')) {
    return 'URL must start with https://';
  }

  if (!value.includes(':') || !value.match(/:\d+/)) {
    return 'URL must include port (e.g., :8006)';
  }

  // Basic URL validation
  try {
    new URL(value);
  } catch {
    return 'Invalid URL format';
  }
}

/**
 * Validate subnet CIDR notation (e.g., 10.0.10.0/24)
 */
export function validateSubnet(value: string | undefined): string | Error | undefined {
  // Allow undefined (default will be used)
  if (value === undefined) {
    return;
  }

  if (!value.trim()) {
    return 'Subnet is required';
  }

  // Check CIDR format: IP/prefix
  const cidrPattern = /^(\d{1,3}\.){3}\d{1,3}\/(.+)$/;
  if (!cidrPattern.test(value)) {
    return 'Subnet must be in CIDR format (e.g., 10.0.10.0/24)';
  }

  // Validate IP octets (0-255)
  const [ip, prefix] = value.split('/');
  const octets = ip.split('.').map(Number);

  for (const octet of octets) {
    if (octet < 0 || octet > 255) {
      return 'Invalid IP address (octets must be 0-255)';
    }
  }

  // Validate prefix (0-32)
  const prefixNum = Number(prefix);
  if (prefixNum < 0 || prefixNum > 32) {
    return 'Invalid prefix length (must be 0-32)';
  }
}

/**
 * Validate domain name format
 */
export function validateDomain(value: string | undefined): string | Error | undefined {
  // Allow undefined (default will be used)
  if (value === undefined) {
    return;
  }

  if (!value.trim()) {
    return 'Domain is required';
  }

  // Basic domain format: lowercase, alphanumeric, hyphens, dots
  const domainPattern = /^[a-z0-9]+([\-\.]{1}[a-z0-9]+)*\.[a-z]{2,}$/i;
  if (!domainPattern.test(value)) {
    return 'Invalid domain format (e.g., homelab.local)';
  }
}

/**
 * Validate email format
 */
export function validateEmail(value: string | undefined): string | Error | undefined {
  // Allow undefined (default will be used)
  if (value === undefined) {
    return;
  }

  if (!value.trim()) {
    return 'Email is required';
  }

  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailPattern.test(value)) {
    return 'Invalid email format';
  }
}

/**
 * Validate IP address format
 */
export function validateIpAddress(value: string | undefined): string | Error | undefined {
  // Allow undefined (default will be used)
  if (value === undefined) {
    return;
  }

  if (!value.trim()) {
    return 'IP address is required';
  }

  const ipPattern = /^(\d{1,3}\.){3}\d{1,3}$/;
  if (!ipPattern.test(value)) {
    return 'Invalid IP format (e.g., 1.1.1.1)';
  }

  // Validate octets (0-255)
  const octets = value.split('.').map(Number);
  for (const octet of octets) {
    if (octet < 0 || octet > 255) {
      return 'Invalid IP address (octets must be 0-255)';
    }
  }
}

/**
 * Validate non-empty string (allows undefined for prompts with default values)
 */
export function validateRequired(fieldName: string) {
  return (value: string | undefined): string | Error | undefined => {
    // Allow undefined (default will be used)
    if (value === undefined) {
      return;
    }

    if (!value.trim()) {
      return `${fieldName} is required`;
    }
  };
}

/**
 * Validate required field with no defaults (for password fields)
 */
export function validateRequiredNoDefault(fieldName: string) {
  return (value: string | undefined): string | Error | undefined => {
    // Reject undefined - no default value for this field
    if (value === undefined || !value.trim()) {
      return `${fieldName} is required`;
    }
  };
}

/**
 * Validate space-separated list of IP addresses
 */
export function validateIpAddressList(value: string | undefined): string | Error | undefined {
  // Allow undefined (default will be used)
  if (value === undefined) {
    return;
  }

  if (!value.trim()) {
    return 'At least one IP address is required';
  }

  // Split by spaces (any amount of whitespace)
  const ips = value.trim().split(/\s+/);

  // Validate each IP
  for (const ip of ips) {
    const error = validateIpAddress(ip);
    if (error) {
      return `Invalid IP address '${ip}': ${error}`;
    }
  }
}
