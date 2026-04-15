import { startNetwork } from './container-manager';
import type { NetworkConfig, NetworkHandle, TopologyPreset } from './types';

export class NetworkBuilder {
  private config: NetworkConfig = {
    topology: 'default',
    dmzMachines: [],
    appMachines: [],
    secureMachines: [],
    internalMachines: [],
    dhcpClient: false,
    domain: 'iamtheinternet.org',
    ddnsPassword: 'test123',
    verifyRouting: process.env.VERIFY_ROUTING === '1',
    managementVolumes: [],
  };

  topology(preset: TopologyPreset): this {
    this.config.topology = preset;
    return this;
  }

  dmz(machines: Record<string, string>): this {
    for (const [name, ip] of Object.entries(machines)) {
      this.config.dmzMachines.push({ name, ip, zone: 'dmz' });
    }
    return this;
  }

  app(machines: Record<string, string>): this {
    for (const [name, ip] of Object.entries(machines)) {
      this.config.appMachines.push({ name, ip, zone: 'app' });
    }
    return this;
  }

  secure(machines: Record<string, string>): this {
    for (const [name, ip] of Object.entries(machines)) {
      this.config.secureMachines.push({ name, ip, zone: 'secure' });
    }
    return this;
  }

  internal(machines: Record<string, string>): this {
    for (const [name, ip] of Object.entries(machines)) {
      this.config.internalMachines.push({ name, ip, zone: 'internal' });
    }
    return this;
  }

  withDhcpClient(): this {
    this.config.dhcpClient = true;
    return this;
  }

  domain(domain: string): this {
    this.config.domain = domain;
    return this;
  }

  withRoutingVerification(): this {
    this.config.verifyRouting = true;
    return this;
  }

  /** Mount a host directory into the management container */
  mount(hostPath: string, containerPath: string): this {
    this.config.managementVolumes.push(`${hostPath}:${containerPath}`);
    return this;
  }

  /**
   * Set the path to the Celilo project root. This directory is mounted
   * into the management container at /celilo, providing access to the
   * Celilo CLI and module source code.
   *
   * If not set, auto-detected by walking up from the @celilo/e2e package.
   */
  celilo(rootPath: string): this {
    this.config.celiloRoot = rootPath;
    return this;
  }

  async start(): Promise<NetworkHandle> {
    return startNetwork(this.config);
  }
}

export function network(): NetworkBuilder {
  return new NetworkBuilder();
}
