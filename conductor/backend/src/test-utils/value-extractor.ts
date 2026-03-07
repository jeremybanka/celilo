/**
 * Value Extraction Testing
 *
 * Extracts values from generated Terraform and Ansible files to verify
 * that variable substitution happened correctly.
 */

import { readFile } from 'node:fs/promises';
import * as yaml from 'yaml';

export interface ExtractedValues {
  terraform: {
    vmid?: number;
    hostname?: string;
    ip?: string;
    gateway?: string;
    vlan?: number;
    cores?: number;
    memory?: number;
    storage?: string;
    rootfs_size?: string;
  };
  ansible: {
    dns_primary?: string;
    dns_fallback?: string;
    gateway?: string;
  };
}

export interface ValueExtractionResult {
  pass: boolean;
  extracted: ExtractedValues;
  expected: ExtractedValues;
  mismatches: Array<{
    path: string;
    expected: unknown;
    actual: unknown;
  }>;
}

/**
 * Extract values from Terraform main.tf file
 *
 * @param terraformPath - Path to main.tf file
 * @returns Extracted Terraform values
 */
export async function extractTerraformValues(
  terraformPath: string,
): Promise<ExtractedValues['terraform']> {
  const content = await readFile(terraformPath, 'utf-8');
  const values: ExtractedValues['terraform'] = {};

  // Extract vmid (integer)
  const vmidMatch = content.match(/vmid\s*=\s*(\d+)/);
  if (vmidMatch) {
    values.vmid = Number.parseInt(vmidMatch[1] || '0', 10);
  }

  // Extract hostname (string)
  const hostnameMatch = content.match(/hostname\s*=\s*"([^"]+)"/);
  if (hostnameMatch) {
    values.hostname = hostnameMatch[1];
  }

  // Extract IP address from network block
  const ipMatch = content.match(/ip\s*=\s*"([^"]+)"/);
  if (ipMatch) {
    values.ip = ipMatch[1];
  }

  // Extract gateway from network block
  const gwMatch = content.match(/gw\s*=\s*"([^"]+)"/);
  if (gwMatch) {
    values.gateway = gwMatch[1];
  }

  // Extract VLAN tag (integer)
  const tagMatch = content.match(/tag\s*=\s*(\d+)/);
  if (tagMatch) {
    values.vlan = Number.parseInt(tagMatch[1] || '0', 10);
  }

  // Extract cores (integer)
  const coresMatch = content.match(/cores\s*=\s*(\d+)/);
  if (coresMatch) {
    values.cores = Number.parseInt(coresMatch[1] || '0', 10);
  }

  // Extract memory (integer)
  const memoryMatch = content.match(/memory\s*=\s*(\d+)/);
  if (memoryMatch) {
    values.memory = Number.parseInt(memoryMatch[1] || '0', 10);
  }

  // Extract storage from rootfs block
  const storageMatch = content.match(/rootfs\s*{[^}]*storage\s*=\s*"([^"]+)"/s);
  if (storageMatch) {
    values.storage = storageMatch[1];
  }

  // Extract rootfs size
  const sizeMatch = content.match(/rootfs\s*{[^}]*size\s*=\s*"([^"]+)"/s);
  if (sizeMatch) {
    values.rootfs_size = sizeMatch[1];
  }

  return values;
}

/**
 * Extract values from Ansible tasks file
 *
 * @param ansiblePath - Path to tasks/main.yml file
 * @returns Extracted Ansible values
 */
export async function extractAnsibleValues(
  ansiblePath: string,
): Promise<ExtractedValues['ansible']> {
  const content = await readFile(ansiblePath, 'utf-8');
  const values: ExtractedValues['ansible'] = {};

  // Extract DNS primary
  const dnsMatch = content.match(/DNS=([^\n]+)/);
  if (dnsMatch) {
    values.dns_primary = dnsMatch[1]?.trim();
  }

  // Extract DNS fallback
  const fallbackMatch = content.match(/FallbackDNS=([^\n]+)/);
  if (fallbackMatch) {
    values.dns_fallback = fallbackMatch[1]?.trim();
  }

  // Extract gateway from route configuration
  const gatewayMatch = content.match(/Gateway=([^\n]+)/);
  if (gatewayMatch) {
    values.gateway = gatewayMatch[1]?.trim();
  }

  return values;
}

/**
 * Compare extracted values against expected test values
 *
 * @param generatedDir - Path to generated output directory
 * @param expectedValues - Expected values from test-values.yml
 * @returns Comparison result
 */
export async function compareExtractedValues(
  generatedDir: string,
  expectedValues: {
    terraform: ExtractedValues['terraform'];
    ansible: ExtractedValues['ansible'];
  },
): Promise<ValueExtractionResult> {
  const mismatches: ValueExtractionResult['mismatches'] = [];

  // Extract Terraform values
  const terraformPath = `${generatedDir}/terraform/main.tf`;
  const extractedTerraform = await extractTerraformValues(terraformPath);

  // Extract Ansible values
  const ansiblePath = `${generatedDir}/ansible/roles/homebridge/tasks/main.yml`;
  const extractedAnsible = await extractAnsibleValues(ansiblePath);

  // Compare Terraform values
  for (const [key, expectedValue] of Object.entries(expectedValues.terraform)) {
    const actualValue = extractedTerraform[key as keyof typeof extractedTerraform];
    if (actualValue !== expectedValue) {
      mismatches.push({
        path: `terraform.${key}`,
        expected: expectedValue,
        actual: actualValue,
      });
    }
  }

  // Compare Ansible values
  for (const [key, expectedValue] of Object.entries(expectedValues.ansible)) {
    const actualValue = extractedAnsible[key as keyof typeof extractedAnsible];
    if (actualValue !== expectedValue) {
      mismatches.push({
        path: `ansible.${key}`,
        expected: expectedValue,
        actual: actualValue,
      });
    }
  }

  return {
    pass: mismatches.length === 0,
    extracted: {
      terraform: extractedTerraform,
      ansible: extractedAnsible,
    },
    expected: expectedValues,
    mismatches,
  };
}

/**
 * Format value extraction mismatches for display
 *
 * @param result - Value extraction result
 * @returns Formatted string
 */
export function formatValueMismatches(result: ValueExtractionResult): string {
  if (result.pass) {
    return 'All values match expected configuration';
  }

  const lines: string[] = [];

  for (const mismatch of result.mismatches) {
    lines.push(`❌ ${mismatch.path}`);
    lines.push(`   Expected: ${JSON.stringify(mismatch.expected)}`);
    lines.push(`   Actual:   ${JSON.stringify(mismatch.actual)}`);
    lines.push('');
  }

  return lines.join('\n');
}
