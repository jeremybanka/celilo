/**
 * Config shape for the signal module.
 *
 * Hand-written rather than generated: the module is new and its manifest is
 * the source of truth until `module import` regenerates this.
 */
export interface SignalConfig {
  hostname: string;
  target_ip: string;
  rpc_port: number;
  signal_cli_version: string;
  [key: string]: unknown;
}
