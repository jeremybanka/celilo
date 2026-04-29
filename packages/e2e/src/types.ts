export type Zone = 'dmz' | 'app' | 'secure' | 'internal';

export interface MachineSpec {
  name: string;
  ip: string;
  zone: Zone;
  /** Use the Docker-capable image (normally only app zone; set for internal machines that need Docker) */
  docker?: boolean;
  /** Override the Dockerfile used for this machine (relative to the e2e package) */
  dockerfile?: string;
}

export type TopologyPreset = 'default' | 'direct-internet';

export interface NetworkConfig {
  topology: TopologyPreset;
  dmzMachines: MachineSpec[];
  appMachines: MachineSpec[];
  secureMachines: MachineSpec[];
  internalMachines: MachineSpec[];
  domain: string;
  ddnsPassword: string;
  verifyRouting: boolean;
  /** Extra volume mounts for the management container (host:container format) */
  managementVolumes: string[];
  /** Include a DHCP client container on the internal network */
  dhcpClient: boolean;
  /**
   * Absolute path to the Celilo project root (the directory containing apps/celilo/).
   * Mounted into the management container at /celilo so the CLI is available.
   * If not set, auto-detected by walking up from the package directory.
   */
  celiloRoot?: string;
  /**
   * Skip DNS zone scrubbing before the test starts. Useful for --keep
   * debugging where you want to inspect the exact DNS state left by a
   * previous test. Default: false (scrub runs).
   */
  skipDnsScrub?: boolean;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Error thrown when a celilo CLI command exits non-zero */
export class CeliloCommandError extends Error {
  constructor(
    public readonly cmd: string,
    public readonly result: ExecResult,
  ) {
    const tail = result.stdout.slice(-500) + result.stderr.slice(-200);
    super(`celilo ${cmd} failed (exit ${result.exitCode}):\n${tail}`);
    this.name = 'CeliloCommandError';
  }
}

export interface NetworkHandle {
  /**
   * Run a celilo CLI command on the management machine.
   * Throws CeliloCommandError on non-zero exit.
   * Pass `{ check: false }` to get the raw ExecResult instead.
   */
  celilo(cmd: string, timeoutMs?: number): Promise<ExecResult>;
  celilo(cmd: string, opts: { check: false; timeoutMs?: number }): Promise<ExecResult>;

  /** Execute an arbitrary command in any container */
  exec(container: string, cmd: string, timeoutMs?: number): Promise<ExecResult>;

  /**
   * Pause the test and drop into an interactive shell for debugging.
   * The test resumes when you exit the shell.
   *
   * @param container - Which container to shell into (default: 'management')
   */
  debug(container?: string): Promise<void>;

  /** Resolve a DNS name from the management machine */
  dig(name: string): Promise<string>;

  /** Wait for a condition with timeout */
  waitFor(
    check: () => Promise<boolean>,
    timeoutMs: number,
    label: string,
  ): Promise<void>;

  /**
   * Set the Caddy ACME CA to the Pebble endpoint so TLS certificates are
   * issued by the simulated Let's Encrypt rather than the real one.
   *
   * Call this after importing the caddy module and before deploying it.
   * Every e2e test that involves TLS must call this — it is not automatic
   * so the call site is self-documenting.
   */
  configureAcme(): Promise<void>;

  /**
   * Package a local module and upload it to the e2e registry so it can be
   * imported via `celilo module import public-registry <name>`.
   *
   * @param localPath - Absolute or relative path to the module source directory
   */
  publishModule(localPath: string): Promise<void>;

  /** Tear down the entire network */
  stop(): Promise<void>;

  /** The docker-compose project name (for debugging) */
  projectName: string;
}

export const ZONE_GATEWAYS: Record<Zone, string> = {
  dmz: '10.0.10.1',
  app: '10.0.20.1',
  secure: '10.0.30.1',
  internal: '192.168.0.254',
};

export const ZONE_SUBNETS: Record<Zone, string> = {
  dmz: '10.0.10.0/24',
  app: '10.0.20.0/24',
  secure: '10.0.30.0/24',
  internal: '192.168.0.0/24',
};
