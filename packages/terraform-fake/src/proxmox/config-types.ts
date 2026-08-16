/**
 * How an LXC config must be TYPED on the way back out.
 *
 * A create arrives form-encoded, so every value is a string. Real Proxmox
 * returns the numeric ones as JSON numbers, and the Terraform provider asserts
 * those types WITHOUT the comma-ok form — so a mismatch is a panic that takes
 * the whole plugin down, not an error it reports:
 *
 *     panic: interface conversion: interface {} is string, not float64
 *       proxmox/config__lxc.go:111  NewConfigLxcFromApi
 *
 * Echoing the create body back verbatim hits that immediately.
 *
 * The obvious fix — coerce anything that looks numeric — panics the other way a
 * few lines later, because `cpulimit` is semantically a number and parsed as a
 * *string* which the provider then runs through `strconv.Atoi`. That one field
 * is why this list is explicit rather than a regex.
 *
 * Source of truth: every `lxcConfig["k"].(float64)` assertion in
 * `NewConfigLxcFromApi`, proxmox-api-go @898857dc25c5. Everything the provider
 * reads and is not listed here it asserts as a string:
 *
 *   arch, cmode, cpulimit, description, hookscript, hostname, lock,
 *   nameserver, ostype, searchdomain, startup, tags
 *
 * If you are adding support for a newer provider version, re-extract this from
 * its source rather than guessing. Guessing is how the two panics above were
 * found.
 */
export const NUMERIC_LXC_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'console',
  'cores',
  'cpuunits',
  'memory',
  'onboot',
  'protection',
  'swap',
  'template',
  'tty',
  'unprivileged',
]);

/**
 * Re-type a form-encoded config for the read-back, so the provider's type
 * assertions hold.
 *
 * A hostname of "12345" stays the string "12345" — which is the whole reason
 * this keys off a list rather than "does it parse as a number".
 */
export function typeLxcConfig(config: Record<string, string>): Record<string, string | number> {
  const typed: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(config)) {
    typed[key] = NUMERIC_LXC_CONFIG_KEYS.has(key) && value !== '' ? Number(value) : value;
  }
  return typed;
}
