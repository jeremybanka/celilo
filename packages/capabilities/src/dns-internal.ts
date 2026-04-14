/**
 * @celilo/capabilities - internal DNS capability interface
 *
 * Shape of the dns_internal capability. Provided by modules that run an
 * internal DNS server (e.g., Technitium). Consumers can register and
 * delete DNS records for split-horizon resolution.
 */

export interface DnsRecordRequest {
  /** Fully qualified hostname (e.g., "www.iamtheinternet.org") */
  host: string;
  /** DNS record type (e.g., "A", "CNAME") */
  type: string;
  /** Record value (e.g., IP address for A records) */
  value: string;
  /** Zone to register in (defaults to primary_zone if omitted) */
  zone?: string;
}

export interface DnsInternalCapability {
  /** Register a DNS record in the internal zone. Idempotent. */
  registerRecord(request: DnsRecordRequest): Promise<void>;

  /** Delete a DNS record from the internal zone. */
  deleteRecord(request: DnsRecordRequest): Promise<void>;
}
