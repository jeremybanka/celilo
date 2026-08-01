// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Signal Notification Transport module.
 *
 * Bidirectional Signal transport for celilo alerts and interview questions. Runs signal-cli in daemon mode with its JSON-RPC socket bound to localhost, and provides the `notification` capability: `send` pages a person, `receive` collects their reply.
 * Enrolled as a SECONDARY DEVICE of an existing Signal account (`signal-cli link`) rather than registering its own phone number. Signal blocks most VOIP ranges and bans bot-ish registrations, so a fresh number is the least reliable path; linking costs nothing and cannot be revoked by a carrier. The trade-off is that messages appear to come from the operator's own account. See openspec/changes/add-alerting/design.md R2.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 *
 * Emitted as a `type` alias rather than an `interface` so it satisfies the
 * `Record<string, unknown>` constraint on `defineHook<Config>`: TypeScript
 * gives type aliases an implicit index signature but withholds one from
 * interfaces (which can be declaration-merged). See v2/issues.
 */
export type SignalConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Deployed system address (auto-derived from infrastructure) */
  target_ip?: string;
  /** Proxmox storage pool (auto-derived from container service) */
  storage?: string;
  /** Hostname for the signal-cli host */
  hostname: string;
  /** Port signal-cli's JSON-RPC daemon listens on. Bound to the host's own address and reachable from celilo-mgr only — never exposed publicly. */
  rpc_port: number;
  /** Full JSON-RPC URL of an EXISTING signal-cli daemon, e.g. http://10.0.0.5:8080/api/v1/rpc. Set this to point celilo at a daemon it did not deploy — an operator already running signal-cli should not have to surrender a machine for a second copy. When set, the address is no longer derived from infrastructure and rpc_port is unused. */
  rpc_endpoint?: string;
  /** signal-cli release to install. Paired with libsignal_deb_url below — signal-cli refuses to load a native from a different libsignal version, and the failure looks like the native being missing entirely. The build recipe verifies the pairing (modules/signal/build/build.sh). */
  signal_cli_version: string;
  /** JRE package for the signal-cli release above. signal-cli 0.14.6 ships class-file version 69 and needs Java 25; an older JRE dies at startup with UnsupportedClassVersionError. */
  java_runtime_package: string;
  /** The libsignal JNI native for linux-aarch64, which upstream does not publish — we build it (modules/signal/build/) and serve it from our own apt repo. Installed only on aarch64 hosts; x86_64 uses the native already bundled in the libsignal-client JAR. */
  libsignal_deb_url: string;
  /** Where signal-cli keeps its state. This directory IS the device identity — losing it un-links the device and every route on this transport goes silent, which is why scripts/backup.ts captures it. Must match SIGNAL_DATA_DIR in scripts/backup.ts. */
  signal_data_dir: string;
  /** Where the signal-cli release tarball is fetched from. Overridable so a sealed network can serve the artifact itself rather than skipping the download — the same reason the ACME directory URL is configurable. The path below the base is fixed, so an override only changes the host. */
  release_base_url: string;
};
