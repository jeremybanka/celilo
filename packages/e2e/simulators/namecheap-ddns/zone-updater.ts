import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const ZONE_DIR = '/config';

/**
 * Update an A record in a Knot zone file and reload.
 *
 * If the host already has an A record, it's replaced.
 * If not, a new one is appended before the end of the file.
 * The SOA serial is incremented on every update.
 */
export function updateZone(domain: string, host: string, ip: string): void {
  const zoneFile = `${ZONE_DIR}/${domain}.zone`;
  let content = readFileSync(zoneFile, 'utf-8');

  // Increment SOA serial (YYYYMMDDnn format — just increment the number)
  content = content.replace(
    /(\d{10})(\s+\d+\s+\d+\s+\d+\s+\d+\s*\))/,
    (_match, serial, rest) => {
      const newSerial = String(Number(serial) + 1);
      return `${newSerial}${rest}`;
    },
  );

  // Check if host already has an A record. Match ANY existing value (\S+),
  // not just dotted-decimal: a prior update may have written a malformed
  // value (e.g. an IPv6-mapped address), and a fresh update must REPLACE it
  // rather than append a duplicate `@` record — two A records for the apex
  // is what knot chokes on.
  const recordRegex = new RegExp(`^${escapeRegex(host)}\\s+IN\\s+A\\s+\\S+`, 'm');

  if (recordRegex.test(content)) {
    // Replace existing record
    content = content.replace(recordRegex, `${host}    IN A    ${ip}`);
  } else {
    // Append new record
    content = content.trimEnd() + `\n${host}    IN A    ${ip}\n`;
  }

  writeFileSync(zoneFile, content);

  // Reload the zone in Knot
  try {
    execSync(`knotc zone-reload ${domain}`, { timeout: 5000 });
  } catch (err) {
    console.error(`Failed to reload zone ${domain}:`, err);
  }
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
