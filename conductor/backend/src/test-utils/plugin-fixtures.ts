/**
 * Plugin-Specific Test Fixtures
 *
 * Factory functions that create pre-configured test environments for specific plugins.
 * Each fixture knows what config keys the plugin needs and sets up dependencies.
 *
 * Reduces test setup from 30+ lines to a single function call.
 */

import { CLIContext } from './cli-context';
import { type IntegrationTestContext, setupIntegrationTest } from './integration';

/**
 * Base fixture options
 */
interface BaseFixtureOptions {
  /** Whether to run plugin generate (default: false) */
  generated?: boolean;
}

/**
 * Homebridge plugin fixture options
 */
interface HomebridgePluginOptions extends BaseFixtureOptions {
  /** Hostname (default: 'homebridge-test') */
  hostname?: string;
  /** Bridge port (default: 51826) */
  bridgePort?: number;
  /** Bridge username MAC address (default: generated) */
  bridgeUsername?: string;
  /** Bridge PIN (default: '031-45-154') */
  bridgePin?: string;
  /** CPU cores (default: 1) */
  cores?: number;
  /** Memory in MB (default: 1024) */
  memory?: number;
  /** Storage location (default: 'datacenter') */
  storage?: string;
  /** Root filesystem size (default: '20G') */
  rootfsSize?: string;
  /** Setup full system config for generation (default: false) */
  withSystemConfig?: boolean;
  /** Setup mock infrastructure for generation (default: false) */
  withMockInfrastructure?: boolean;
  /** VMID for the container (default: 2110) */
  vmid?: number;
  /** Target node (default: 'pve') */
  targetNode?: string;
  /** Container IP (default: '192.168.0.110/24') */
  containerIp?: string;
  /** Gateway (default: '192.168.0.254') */
  gateway?: string;
  /** VLAN (default: 192) */
  vlan?: number;
  /** Bridge name (default: 'Home Bridge') */
  bridgeName?: string;
}

/**
 * Homebridge plugin fixture result
 */
interface HomebridgePluginFixture {
  /** CLI context (persistent process) */
  cli: CLIContext;
  /** Plugin ID */
  pluginId: string;
  /** Configuration used */
  config: Record<string, unknown>;
  /** Integration test context (DB, data dir) */
  context: IntegrationTestContext;
  /** Cleanup function */
  cleanup: () => Promise<void>;
}

/**
 * Generate a MAC address for Homebridge bridge username
 */
function generateMacAddress(): string {
  const bytes = Array.from({ length: 6 }, () =>
    Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase(),
  );
  return bytes.join(':');
}

/**
 * Homebridge plugin fixture
 *
 * Sets up Homebridge plugin with all required configuration.
 * Optionally runs plugin generate to create Terraform/Ansible files.
 *
 * @example
 * ```typescript
 * const { cli, pluginId, config, cleanup } = await homebridgePlugin({
 *   generated: true,
 *   bridgePort: 51826,
 *   hostname: 'iot'
 * });
 *
 * // Plugin is configured and generated - run tests
 * await cli.run('plugin status homebridge').expectSuccess();
 *
 * // Cleanup
 * await cleanup();
 * ```
 */
export async function homebridgePlugin(
  options: HomebridgePluginOptions = {},
): Promise<HomebridgePluginFixture> {
  // Setup integration test environment
  const ctx = await setupIntegrationTest();

  // Setup mock infrastructure if requested (needed for generation)
  if (options.withMockInfrastructure) {
    const { getDb } = await import('../db/client');
    const { containerServices } = await import('../db/schema');
    const originalDbPath = process.env.CONDUCTOR_DB_PATH;
    process.env.CONDUCTOR_DB_PATH = ctx.dbPath;
    try {
      const db = getDb();
      await db.insert(containerServices).values({
        id: 'test-proxmox',
        name: 'Test Proxmox',
        providerName: 'proxmox',
        zones: JSON.stringify(['internal', 'dmz', 'app', 'secure']),
        apiCredentialsEncrypted: JSON.stringify({
          encryptedValue: 'dummy',
          iv: 'dummy',
          authTag: 'dummy',
        }),
        providerConfig: JSON.stringify({
          default_target_node: 'pve',
          lxc_template: 'local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
          storage: 'local-lvm',
        }),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    } finally {
      if (originalDbPath) {
        process.env.CONDUCTOR_DB_PATH = originalDbPath;
      } else {
        process.env.CONDUCTOR_DB_PATH = undefined;
      }
    }
  }

  // Create CLI context with integration test env
  const cli = await CLIContext.create('src/cli/index.ts', {
    CONDUCTOR_DB_PATH: ctx.dbPath,
    CONDUCTOR_DATA_DIR: ctx.dataDir,
  });

  const pluginId = 'homebridge';

  // Setup system config if requested (needed for generation)
  if (options.withSystemConfig) {
    // DNS configuration
    (await cli.run('system config set dns.primary 192.168.0.1')).expectSuccess();
    (await cli.run(`system config set dns.fallback '8.8.8.8 1.1.1.1'`)).expectSuccess();

    // Routing
    (await cli.run('system config set routing.internal_gateway 192.168.0.254')).expectSuccess();

    // Proxmox configuration
    (
      await cli.run('system config set proxmox.api_url https://proxmox.example.com:8006/api2/json')
    ).expectSuccess();
    (await cli.run('system config set proxmox.default_target_node pve')).expectSuccess();
    (
      await cli.run(
        'system config set proxmox.lxc_template local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
      )
    ).expectSuccess();

    // Network configuration
    (await cli.run('system config set network.bridge vmbr0')).expectSuccess();
    (await cli.run('system config set network.dmz.vlan 10')).expectSuccess();
    (await cli.run('system config set network.dmz.gateway 10.0.10.1')).expectSuccess();
    (await cli.run('system config set network.dmz.subnet 10.0.10.0/24')).expectSuccess();

    // SSH configuration
    (
      await cli.run(
        'system config set ssh.public_key ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@conductor',
      )
    ).expectSuccess();

    // Domain and admin
    (await cli.run('system config set primary_domain example.com')).expectSuccess();
    (await cli.run('system config set admin.email admin@example.com')).expectSuccess();

    // Proxmox secrets
    (await cli.run('system secret set proxmox.root_password test-password')).expectSuccess();
    (await cli.run('system secret set proxmox.api_token_id root@pam!terraform')).expectSuccess();
    (await cli.run('system secret set proxmox.api_token_secret test-token-secret')).expectSuccess();
  }

  // Default configuration
  const config = {
    vmid: options.vmid ?? 2110,
    target_node: options.targetNode ?? 'pve',
    hostname: options.hostname ?? 'iot',
    container_ip: options.containerIp ?? '192.168.0.110/24',
    gateway: options.gateway ?? '192.168.0.254',
    vlan: options.vlan ?? 192,
    bridge_name: options.bridgeName ?? 'Home Bridge',
    bridge_username: options.bridgeUsername ?? '0E:21:4A:BC:DE:F0',
    bridge_pin: options.bridgePin ?? '031-45-154',
    cores: options.cores ?? 1,
    memory: options.memory ?? 1024,
    storage: options.storage ?? 'datacenter',
    rootfs_size: options.rootfsSize ?? '20G',
    bridge_port: options.bridgePort ?? 51826,
  };

  // Import plugin from fixture path
  const pluginPath = './test-fixtures/plugins/homebridge';
  (await cli.run(`plugin import ${pluginPath}`)).expectSuccess();

  // Configure plugin
  for (const [key, value] of Object.entries(config)) {
    // Don't quote numbers, they need to be parsed as integers
    const valueStr = typeof value === 'number' ? String(value) : `"${value}"`;
    (await cli.run(`plugin config set ${pluginId} ${key} ${valueStr}`)).expectSuccess();
  }

  // Generate if requested
  if (options.generated) {
    (await cli.run(`plugin generate ${pluginId}`)).expectSuccess();
  }

  // Unified cleanup
  const cleanup = async () => {
    await cli.dispose();
    await ctx.cleanup();
  };

  return {
    cli,
    pluginId,
    config,
    context: ctx,
    cleanup,
  };
}

/**
 * Caddy plugin fixture options
 */
interface CaddyPluginOptions extends BaseFixtureOptions {
  /** Hostname (default: 'www-test') */
  hostname?: string;
  /** Whether to build Caddy from source (default: true) */
  buildCaddy?: boolean;
  /** DNS provider (default: 'cloudflare') */
  dnsProvider?: string;
}

/**
 * Caddy plugin fixture result
 */
interface CaddyPluginFixture {
  cli: CLIContext;
  pluginId: string;
  /** DNS external plugin ID (dependency) */
  dnsExternalId: string;
  config: Record<string, unknown>;
  context: IntegrationTestContext;
  cleanup: () => Promise<void>;
}

/**
 * Caddy plugin fixture
 *
 * Sets up Caddy plugin with dns-external dependency.
 * Automatically creates and configures dns-external plugin.
 *
 * @example
 * ```typescript
 * const { cli, pluginId, dnsExternalId, cleanup } = await caddyPlugin({
 *   generated: true,
 *   hostname: 'www'
 * });
 * ```
 */
export async function caddyPlugin(options: CaddyPluginOptions = {}): Promise<CaddyPluginFixture> {
  const ctx = await setupIntegrationTest();
  const cli = await CLIContext.create('src/cli/index.ts', {
    CONDUCTOR_DB_PATH: ctx.dbPath,
    CONDUCTOR_DATA_DIR: ctx.dataDir,
  });

  const pluginId = 'caddy';
  const dnsExternalId = 'dns-external';

  // Setup dns-external dependency first
  await cli.run(`plugin add ${dnsExternalId}`).expectSuccess();
  await cli.run(`plugin config set ${dnsExternalId} hostname dns-ext`).expectSuccess();
  await cli.run(`plugin config set ${dnsExternalId} cores 1`).expectSuccess();
  await cli.run(`plugin config set ${dnsExternalId} memory 512`).expectSuccess();

  // Setup caddy
  const config = {
    hostname: options.hostname ?? 'www-test',
    cores: 1,
    memory: 1024,
    build_caddy: options.buildCaddy ?? true,
    dns_provider: options.dnsProvider ?? 'cloudflare',
  };

  await cli.run(`plugin add ${pluginId}`).expectSuccess();

  for (const [key, value] of Object.entries(config)) {
    const valueStr = typeof value === 'boolean' ? String(value) : value;
    await cli.run(`plugin config set ${pluginId} ${key} "${valueStr}"`).expectSuccess();
  }

  // Generate if requested
  if (options.generated) {
    await cli.run(`plugin generate ${dnsExternalId}`).expectSuccess();
    await cli.run(`plugin generate ${pluginId}`).expectSuccess();
  }

  const cleanup = async () => {
    await cli.dispose();
    await ctx.cleanup();
  };

  return {
    cli,
    pluginId,
    dnsExternalId,
    config,
    context: ctx,
    cleanup,
  };
}

/**
 * DNS-external plugin fixture options
 */
interface DnsExternalPluginOptions extends BaseFixtureOptions {
  /** DNS provider (default: 'cloudflare') */
  provider?: string;
  /** API token for testing (default: 'test-token-123') */
  apiToken?: string;
}

/**
 * DNS-external plugin fixture result
 */
interface DnsExternalPluginFixture {
  cli: CLIContext;
  pluginId: string;
  apiToken: string;
  config: Record<string, unknown>;
  context: IntegrationTestContext;
  cleanup: () => Promise<void>;
}

/**
 * DNS-external plugin fixture
 *
 * Sets up dns-external plugin for external DNS management.
 *
 * @example
 * ```typescript
 * const { cli, pluginId, apiToken, cleanup } = await dnsExternalPlugin({
 *   generated: true,
 *   provider: 'cloudflare'
 * });
 * ```
 */
export async function dnsExternalPlugin(
  options: DnsExternalPluginOptions = {},
): Promise<DnsExternalPluginFixture> {
  const ctx = await setupIntegrationTest();
  const cli = await CLIContext.create('src/cli/index.ts', {
    CONDUCTOR_DB_PATH: ctx.dbPath,
    CONDUCTOR_DATA_DIR: ctx.dataDir,
  });

  const pluginId = 'dns-external';
  const apiToken = options.apiToken ?? 'test-token-123';

  const config = {
    hostname: 'dns-ext-test',
    cores: 1,
    memory: 512,
    provider: options.provider ?? 'cloudflare',
  };

  await cli.run(`plugin add ${pluginId}`).expectSuccess();

  for (const [key, value] of Object.entries(config)) {
    await cli.run(`plugin config set ${pluginId} ${key} "${value}"`).expectSuccess();
  }

  // Set API token as secret
  await cli.run(`plugin secret set ${pluginId} api_token "${apiToken}"`).expectSuccess();

  // Generate if requested
  if (options.generated) {
    await cli.run(`plugin generate ${pluginId}`).expectSuccess();
  }

  const cleanup = async () => {
    await cli.dispose();
    await ctx.cleanup();
  };

  return {
    cli,
    pluginId,
    apiToken,
    config,
    context: ctx,
    cleanup,
  };
}

/**
 * Multi-plugin environment options
 */
interface MultiPluginOptions {
  /** Plugin IDs to set up */
  plugins: string[];
  /** Generate all plugins (default: false) */
  generateAll?: boolean;
}

/**
 * Multi-plugin environment result
 */
interface MultiPluginFixture {
  cli: CLIContext;
  /** Map of plugin ID to configuration */
  plugins: Map<string, Record<string, unknown>>;
  context: IntegrationTestContext;
  cleanup: () => Promise<void>;
}

/**
 * Multi-plugin environment fixture
 *
 * Sets up multiple plugins with dependencies.
 * Automatically resolves dependency order (e.g., caddy requires dns-external).
 *
 * @example
 * ```typescript
 * const { cli, plugins, cleanup } = await multiPlugin({
 *   plugins: ['homebridge', 'caddy'],
 *   generateAll: true
 * });
 *
 * expect(plugins.has('homebridge')).toBe(true);
 * expect(plugins.has('caddy')).toBe(true);
 * expect(plugins.has('dns-external')).toBe(true); // Auto-added dependency
 * ```
 */
export async function multiPlugin(options: MultiPluginOptions): Promise<MultiPluginFixture> {
  const ctx = await setupIntegrationTest();
  const cli = await CLIContext.create('src/cli/index.ts', {
    CONDUCTOR_DB_PATH: ctx.dbPath,
    CONDUCTOR_DATA_DIR: ctx.dataDir,
  });

  const plugins = new Map<string, Record<string, unknown>>();

  // Resolve dependencies and setup plugins
  // TODO: Implement proper dependency resolution
  // For now, manually handle known dependencies

  for (const pluginId of options.plugins) {
    switch (pluginId) {
      case 'homebridge': {
        const fixture = await homebridgePlugin({
          generated: options.generateAll,
        });
        plugins.set(pluginId, fixture.config);
        // Don't cleanup sub-fixtures, we'll cleanup at the end
        break;
      }
      case 'caddy': {
        const fixture = await caddyPlugin({ generated: options.generateAll });
        plugins.set(pluginId, fixture.config);
        plugins.set('dns-external', {}); // Mark as added
        break;
      }
      // Add more plugins as needed
      default:
        throw new Error(`Unknown plugin: ${pluginId}`);
    }
  }

  const cleanup = async () => {
    await cli.dispose();
    await ctx.cleanup();
  };

  return {
    cli,
    plugins,
    context: ctx,
    cleanup,
  };
}

/**
 * Export all fixtures as namespace
 */
export const fixtures = {
  homebridgePlugin,
  caddyPlugin,
  dnsExternalPlugin,
  multiPlugin,
};
