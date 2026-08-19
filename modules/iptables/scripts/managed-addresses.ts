/**
 * Reboot-persistent ownership of the firewall's Celilo-managed /32 addresses.
 *
 * iptables DNAT rules do not make their destination IPs answer ARP. The shared
 * natIp and dedicated ingressIp values therefore have to exist on the physical
 * leg carrying their declared zone. `ip addr add` made them reachable during a
 * converge, but lost them on every reboot while rules.v4 survived.
 *
 * This renderer installs one systemd oneshot plus a complete desired-address
 * script. The script records only addresses it previously applied, adds the new
 * desired set before removing stale members, and never touches base interface
 * addresses or aliases owned by an operator or another module.
 */

import { applyRenderedConfig } from '@celilo/capabilities';
import type { Runner } from '@celilo/capabilities';

export interface ManagedAddress {
  ip: string;
  iface: string;
}

const UNIT_NAME = 'celilo-iptables-addresses.service';
const UNIT_PATH = `/etc/systemd/system/${UNIT_NAME}`;
const SCRIPT_PATH = '/etc/celilo/iptables-managed-addresses.sh';
const STATE_PREFIX = '/var/lib/celilo/iptables/managed-addresses';

/** Static unit: the desired address set lives in the separately rendered script. */
export function renderManagedAddressesUnit(): string {
  return `[Unit]
Description=Celilo-managed firewall ingress addresses
Wants=network-online.target
After=network-online.target
Before=dnsmasq.service

[Service]
Type=oneshot
ExecStart=/bin/sh ${SCRIPT_PATH}
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`;
}

/** Stable, duplicate-free ordering keeps deploy diffs and retained state legible. */
function canonicalAddresses(addresses: ManagedAddress[]): ManagedAddress[] {
  return [
    ...new Map(addresses.map((address) => [`${address.ip} ${address.iface}`, address])).values(),
  ].sort((a, b) => a.ip.localeCompare(b.ip) || a.iface.localeCompare(b.iface));
}

/**
 * Render the complete desired-address reconciler.
 *
 * Additions happen before removals so replacing an ingress does not create a
 * needless reachability gap. The applied-state file is the ownership boundary:
 * an address absent from it is never deleted, even if it is a /32 on the same
 * interface.
 */
export function renderManagedAddressesScript(addresses: ManagedAddress[]): string {
  const desired = canonicalAddresses(addresses)
    .map(({ ip, iface }) => `${ip} ${iface}`)
    .join('\n');

  return `#!/bin/sh
set -eu

PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH

state_dir=${STATE_PREFIX}
state_file="$state_dir/applied"
desired_file="$(mktemp)"
trap 'rm -f "$desired_file"' EXIT HUP INT TERM

cat > "$desired_file" <<'CELILO_MANAGED_ADDRESSES'
${desired}
CELILO_MANAGED_ADDRESSES

# Validate the complete target set before changing any address.
while read -r address iface; do
  [ -n "\${address:-}" ] || continue
  if ! ip link show dev "$iface" >/dev/null 2>&1; then
    echo "Celilo-managed address $address references missing interface $iface" >&2
    exit 1
  fi
done < "$desired_file"

# Establish every desired ingress before withdrawing obsolete ones.
while read -r address iface; do
  [ -n "\${address:-}" ] || continue
  ip addr replace "$address/32" dev "$iface"
done < "$desired_file"

# Remove only aliases recorded as ours by the preceding successful run.
if [ -f "$state_file" ]; then
  while read -r address iface; do
    [ -n "\${address:-}" ] || continue
    if ! grep -Fqx "$address $iface" "$desired_file"; then
      ip addr del "$address/32" dev "$iface" 2>/dev/null || true
    fi
  done < "$state_file"
fi

mkdir -p "$state_dir"
install -m 600 "$desired_file" "$state_file"
`;
}

/** Install, enable, and immediately reconcile the complete managed-address set. */
export function persistManagedAddresses(
  run: Runner,
  firewallIp: string,
  addresses: ManagedAddress[],
): void {
  const target = { ipv4_address: firewallIp };
  const unit = applyRenderedConfig({
    target,
    path: UNIT_PATH,
    statePath: `${STATE_PREFIX}/unit`,
    content: renderManagedAddressesUnit(),
    validate: 'systemd-analyze verify {path}',
    apply: `systemctl daemon-reload && systemctl enable ${UNIT_NAME}`,
    runner: run,
    timeoutMs: 30_000,
  });
  if (!unit.ok) {
    throw new Error(
      `managed-address unit converge failed: ${unit.stderr || unit.stdout || 'unknown'}`,
    );
  }

  const script = applyRenderedConfig({
    target,
    path: SCRIPT_PATH,
    statePath: `${STATE_PREFIX}/script`,
    content: renderManagedAddressesScript(addresses),
    validate: 'sh -n {path}',
    apply: `systemctl restart ${UNIT_NAME}`,
    runner: run,
    timeoutMs: 30_000,
  });
  if (!script.ok) {
    throw new Error(
      `managed-address reconcile failed: ${script.stderr || script.stdout || 'unknown'}`,
    );
  }
}
