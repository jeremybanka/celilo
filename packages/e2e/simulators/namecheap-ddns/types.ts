export interface DdnsUpdateRequest {
  host: string;
  domain: string;
  password: string;
  ip: string | null;
}

export interface DdnsRecord {
  host: string;
  ip: string;
  updatedAt: Date;
}
