/**
 * Namecheap Dynamic DNS Simulator
 *
 * Mimics the real Namecheap DDNS endpoint:
 *   GET /update?host=<host>&domain=<domain>&password=<password>&ip=<ip>
 *
 * On success, updates the Knot zone file and reloads the zone.
 * Returns XML matching the real Namecheap response format.
 */

import { updateZone } from './zone-updater';
import type { DdnsRecord } from './types';

// Real Namecheap DDNS uses a separate password per domain. The simulator
// supports two modes:
//   1. DDNS_PASSWORDS (JSON object mapping domain→password). Per-domain
//      lookup; password must match the entry for the requested domain.
//   2. DDNS_PASSWORD (single string fallback). Accepted for any domain.
//      Default `test123` keeps single-domain tests working unchanged.
// Mode 1 wins when set; the cross-domain e2e test exercises it via
// docker-compose env to verify per-domain password routing.
const PASSWORD_MAP: Record<string, string> = (() => {
  const raw = process.env.DDNS_PASSWORDS;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    }
  } catch {
    console.warn(`[ddns] Failed to parse DDNS_PASSWORDS env var: ${raw}`);
  }
  return {};
})();
const FALLBACK_PASSWORD = process.env.DDNS_PASSWORD || 'test123';
const PORT = Number(process.env.DDNS_PORT) || 8080;

function expectedPasswordFor(domain: string): string {
  return PASSWORD_MAP[domain] ?? FALLBACK_PASSWORD;
}

// Track registered records for debugging
const records: Map<string, DdnsRecord> = new Map();

function xmlResponse(errCount: number, ip: string, errors: string[]): Response {
  const errorElements = errors
    .map((e, i) => `<Err${i + 1}>${e}</Err${i + 1}>`)
    .join('\n    ');

  const xml = `<?xml version="1.0" encoding="utf-16"?>
<interface-response>
  <Command>SETDNSHOST</Command>
  <Language>eng</Language>
  <IP>${ip}</IP>
  <ErrCount>${errCount}</ErrCount>
  ${errorElements}
  <ResponseCount>0</ResponseCount>
  <Done>true</Done>
  <debug><![CDATA[]]></debug>
</interface-response>`;

  return new Response(xml, {
    status: 200,
    headers: { 'Content-Type': 'application/xml' },
  });
}

function getSourceIp(req: Request): string {
  // In Docker, the source IP comes through headers or we fall back to a default
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();

  // Bun's server provides the remote address via the second argument to fetch
  // but it's not easily accessible here. Default to returning a placeholder
  // that callers should override via the ip= parameter.
  return '0.0.0.0';
}

const server = Bun.serve({
  port: PORT,
  fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === '/update') {
      const host = url.searchParams.get('host');
      const domain = url.searchParams.get('domain');
      const password = url.searchParams.get('password');
      const ip = url.searchParams.get('ip') || getSourceIp(req);

      if (!host || !domain) {
        return xmlResponse(1, '', ['Missing required parameters: host, domain']);
      }

      if (password !== expectedPasswordFor(domain)) {
        return xmlResponse(1, ip, ['Passwords do not match']);
      }

      try {
        updateZone(domain, host, ip);
        records.set(`${host}.${domain}`, { host, ip, updatedAt: new Date() });
        console.log(`[ddns] Updated ${host}.${domain} -> ${ip}`);
        return xmlResponse(0, ip, []);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[ddns] Failed to update zone: ${msg}`);
        return xmlResponse(1, ip, [`Zone update failed: ${msg}`]);
      }
    }

    // Health check / status endpoint
    if (url.pathname === '/status') {
      const status = Object.fromEntries(
        [...records.entries()].map(([k, v]) => [k, { ip: v.ip, updatedAt: v.updatedAt }]),
      );
      return Response.json({ ok: true, records: status });
    }

    return new Response('Not Found', { status: 404 });
  },
});

console.log(`[ddns] Namecheap DDNS simulator listening on port ${server.port}`);
