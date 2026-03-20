/**
 * Machine Detector
 * Auto-detects machine information via SSH
 */

import { execSync } from 'node:child_process';
import type { DetectedMachineInfo } from '../types/infrastructure';

/**
 * Detection error
 */
export class DetectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DetectionError';
  }
}

/**
 * Execute SSH command and return output
 */
function sshExec(ip: string, user: string, keyPath: string, command: string): string {
  try {
    const output = execSync(
      `ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes -i "${keyPath}" ${user}@${ip} "${command}"`,
      {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 10000, // 10 second timeout
      },
    );
    return output.trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new DetectionError(`SSH command failed: ${message}`);
  }
}

/**
 * Detect hostname
 */
function detectHostname(ip: string, user: string, keyPath: string): string {
  const output = sshExec(ip, user, keyPath, 'hostname');
  if (!output) {
    throw new DetectionError('Failed to detect hostname: empty output');
  }
  return output;
}

/**
 * Detect CPU cores
 */
function detectCpuCores(ip: string, user: string, keyPath: string): number {
  const output = sshExec(ip, user, keyPath, 'nproc || grep -c ^processor /proc/cpuinfo');
  const cores = Number.parseInt(output, 10);
  if (Number.isNaN(cores) || cores <= 0) {
    throw new DetectionError(`Invalid CPU cores detected: ${output}`);
  }
  return cores;
}

/**
 * Detect memory in MB
 */
function detectMemory(ip: string, user: string, keyPath: string): number {
  // Get memory line, parse in JavaScript
  const output = sshExec(ip, user, keyPath, 'grep MemTotal /proc/meminfo');

  // Parse "MemTotal:        1048576 kB" -> extract number
  const match = output.match(/MemTotal:\s+(\d+)\s+kB/);
  if (!match) {
    throw new DetectionError(`Invalid memory format: ${output}`);
  }

  const memoryKb = Number.parseInt(match[1], 10);
  if (Number.isNaN(memoryKb) || memoryKb <= 0) {
    throw new DetectionError(`Invalid memory value: ${match[1]}`);
  }
  return Math.floor(memoryKb / 1024);
}

/**
 * Detect disk space in GB
 */
function detectDisk(ip: string, user: string, keyPath: string): number {
  // Get root filesystem size, parse in JavaScript
  const output = sshExec(ip, user, keyPath, 'df -BG / | tail -1');

  // Parse "Filesystem      1G-blocks  Used Available Use% Mounted" -> extract second field
  // Example: "/dev/sda1         20G   5G      14G  27% /"
  const parts = output.split(/\s+/).filter((part) => part.length > 0);
  if (parts.length < 2) {
    throw new DetectionError(`Invalid df output format: ${output}`);
  }

  // Second field should be size in format like "20G"
  const sizeStr = parts[1];
  const match = sizeStr.match(/^(\d+)G$/);
  if (!match) {
    throw new DetectionError(`Invalid disk size format: ${sizeStr}`);
  }

  const diskGb = Number.parseInt(match[1], 10);
  if (Number.isNaN(diskGb) || diskGb <= 0) {
    throw new DetectionError(`Invalid disk size value: ${match[1]}`);
  }
  return diskGb;
}

/**
 * Detect OS information
 */
function detectOsInfo(ip: string, user: string, keyPath: string): string {
  try {
    // Try /etc/os-release first (most modern systems)
    const output = sshExec(
      ip,
      user,
      keyPath,
      "cat /etc/os-release | grep PRETTY_NAME | cut -d'\"' -f2",
    );
    if (output) {
      return output;
    }
  } catch {
    // Fall back to uname if /etc/os-release not available
    try {
      const output = sshExec(ip, user, keyPath, 'uname -s -r');
      return output || 'Unknown Linux';
    } catch {
      return 'Unknown Linux';
    }
  }
  return 'Unknown Linux';
}

/**
 * Detect machine information via SSH
 *
 * @param ip - Machine IP address
 * @param sshUser - SSH username
 * @param sshKeyPath - Path to SSH private key file
 * @returns Detected machine information
 * @throws DetectionError if detection fails
 */
export async function detectMachineInfo(
  ip: string,
  sshUser: string,
  sshKeyPath: string,
): Promise<DetectedMachineInfo> {
  // Validate inputs
  if (!ip) {
    throw new DetectionError('IP address is required');
  }
  if (!sshUser) {
    throw new DetectionError('SSH user is required');
  }
  if (!sshKeyPath) {
    throw new DetectionError('SSH key path is required');
  }

  // Detect all information
  const hostname = detectHostname(ip, sshUser, sshKeyPath);
  const cpu_cores = detectCpuCores(ip, sshUser, sshKeyPath);
  const memory_mb = detectMemory(ip, sshUser, sshKeyPath);
  const disk_gb = detectDisk(ip, sshUser, sshKeyPath);
  const osInfo = detectOsInfo(ip, sshUser, sshKeyPath);

  return {
    hostname,
    osInfo,
    hardware: {
      cpu_cores,
      memory_mb,
      disk_gb,
    },
  };
}

/**
 * Test SSH connectivity to a machine
 *
 * @param ip - Machine IP address
 * @param sshUser - SSH username
 * @param sshKeyPath - Path to SSH private key file
 * @returns True if SSH connection successful
 */
export async function testSshConnection(
  ip: string,
  sshUser: string,
  sshKeyPath: string,
): Promise<boolean> {
  try {
    sshExec(ip, sshUser, sshKeyPath, 'echo test');
    return true;
  } catch {
    return false;
  }
}
