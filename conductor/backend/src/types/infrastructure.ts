import type { NetworkZone } from '../db/schema';

/**
 * Container service provider types
 */
export type ProviderName = 'proxmox' | 'digitalocean' | 'aws' | 'gcp' | 'azure';

/**
 * Proxmox provider configuration
 */
export interface ProxmoxConfig {
  api_url: string;
  api_token_id: string;
  api_token_secret: string;
  default_target_node: string;
  lxc_template: string;
  storage: string;
}

/**
 * Digital Ocean provider configuration
 */
export interface DigitalOceanConfig {
  api_token: string;
  region: string;
  default_image: string;
  size_mappings: Record<string, string>; // e.g., "1-1024" -> "s-1vcpu-1gb"
}

/**
 * Container service (from database)
 */
export interface ContainerService {
  id: string;
  serviceId: string; // User-facing kebab-case identifier
  name: string;
  providerName: ProviderName;
  zones: NetworkZone[];
  apiCredentialsEncrypted: string;
  providerConfig: Record<string, unknown>;
  verified: boolean;
  verifiedAt: Date | null;
  verificationError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Machine hardware specifications
 */
export interface MachineHardware {
  cpu_cores: number;
  memory_mb: number;
  disk_gb: number;
}

/**
 * Machine (from database)
 */
export interface Machine {
  id: string;
  hostname: string;
  zone: NetworkZone;
  ipAddress: string;
  sshUser: string;
  sshKeyEncrypted: string;
  hardware: MachineHardware;
  assignedPluginIds: string[];
  /** Plugin ID this machine is earmarked for, or null/undefined */
  earmarkedPlugin?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Infrastructure type discriminator
 */
export type InfrastructureType = 'machine' | 'container_service';

/**
 * Plugin infrastructure tracking
 */
export interface PluginInfrastructure {
  id: string;
  pluginId: string;
  infrastructureType: InfrastructureType;
  machineId: string | null;
  serviceId: string | null;
  containerMetadata: Record<string, unknown> | null;
  createdAt: Date;
}

/**
 * Infrastructure selection result
 */
export interface InfrastructureSelection {
  type: InfrastructureType;
  machineId?: string;
  serviceId?: string;
}

/**
 * Resource requirements (from plugin manifest)
 */
export interface ResourceRequirements {
  cpu: number;
  memory: number;
  disk: number;
  storage?: string; // Optional, only for container services
  zone: NetworkZone;
}

/**
 * Resource allocation tracking for machines
 */
export interface ResourceAllocation {
  cpu: number;
  memory: number;
  disk: number;
}

/**
 * Connection test result
 */
export interface TestResult {
  success: boolean;
  message?: string;
  details?: Record<string, unknown>;
}

/**
 * Machine detection result
 */
export interface DetectedMachineInfo {
  hostname: string;
  osInfo: string;
  hardware: MachineHardware;
}
