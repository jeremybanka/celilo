/**
 * Pure helpers for composing the stdin script and command that drive
 * `nsupdate` when registering / deleting records via RFC 2136 DNS UPDATE.
 *
 * These are extracted from dns-internal-functions.ts so they can be
 * unit-tested without invoking the real nsupdate binary.
 */

export function fqdn(name: string): string {
  return name.endsWith('.') ? name : `${name}.`;
}

export interface NsupdateScriptOpts {
  serverIp: string;
  serverPort?: number;
  zone: string;
  updates: string[];
}

/**
 * Build the multi-line script that nsupdate reads from stdin.
 * Always ends with `send` and a trailing newline so nsupdate commits.
 */
export function buildNsupdateScript(opts: NsupdateScriptOpts): string {
  const port = opts.serverPort ?? 5353;
  return [
    `server ${opts.serverIp} ${port}`,
    `zone ${fqdn(opts.zone)}`,
    ...opts.updates,
    'send',
    '',
  ].join('\n');
}

/** The single `update add ...` line for a registerRecord request. */
export function buildAddUpdateLine(request: {
  host: string;
  type: string;
  value: string;
  ttl?: number;
}): string {
  const ttl = request.ttl ?? 300;
  return `update add ${fqdn(request.host)} ${ttl} ${request.type} ${request.value}`;
}

/** The single `update delete ...` line for a deleteRecord request. */
export function buildDeleteUpdateLine(request: {
  host: string;
  type: string;
  value: string;
}): string {
  return `update delete ${fqdn(request.host)} ${request.type} ${request.value}`;
}

/** Delete the complete host/type RRset, irrespective of its current values. */
export function buildDeleteRrsetUpdateLine(request: { host: string; type: string }): string {
  return `update delete ${fqdn(request.host)} ${request.type}`;
}

/** The shell command invoking nsupdate with the given TSIG key. */
export function buildNsupdateCommand(opts: { keyName: string; keySecret: string }): string {
  return `nsupdate -y hmac-sha256:${opts.keyName}:${opts.keySecret}`;
}
