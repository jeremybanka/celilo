/**
 * @celilo/capabilities - DHCP server capability interface
 *
 * Shape of the dhcp_server capability. Provided by modules that control
 * a DHCP server (e.g., greenwave ISP router). Consumers can configure
 * which DNS servers are handed out to DHCP clients.
 */

export interface DhcpServerCapability {
  /** Set the DNS servers handed out to DHCP clients. */
  setDnsServers(servers: string[]): Promise<void>;

  /** Get the DNS servers currently configured for DHCP clients. */
  getDnsServers(): Promise<string[]>;

  /** Set the search domain handed out to DHCP clients. */
  setDomainName(domain: string): Promise<void>;

  /** Get the search domain currently configured for DHCP clients. */
  getDomainName(): Promise<string>;
}
