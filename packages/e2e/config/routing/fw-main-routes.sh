#!/bin/bash
set -e

# SSH setup
mkdir -p /root/.ssh
cp /ssh-keys/authorized_keys /root/.ssh/authorized_keys
chmod 700 /root/.ssh
chmod 600 /root/.ssh/authorized_keys
/usr/sbin/sshd

# IP forwarding is set via sysctls in docker-compose
iptables -P FORWARD ACCEPT

# Routing + egress NAT — depends on topology (detected by the presence of an
# isp-external interface).
ip route del default 2>/dev/null || true
if ip -o addr show | grep -q '100.100.0'; then
  # Direct-internet: fw-main has its own external (WAN) interface.
  ip route add default via 100.100.0.101
  # Egress NAT SCOPED to the external/WAN interface (the one with the public
  # 100.100.0.x address) — NOT a blanket MASQUERADE (ISS-0156). Scoping to the WAN
  # means inter-zone traffic (protected↔protected, protected↔internal) keeps its
  # source, so the dmz-resident resolver sees each client's real zone for
  # source-based DNS views. This boot-time rule is what target machines need for
  # egress/DNS BEFORE any module deploys; celilo's iptables module applies the
  # same WAN-scoped MASQUERADE on deploy (idempotent — the production code path).
  EXT_IFACE=$(ip -o addr show | awk '/100\.100\.0\./{print $2; exit}')
  iptables -t nat -A POSTROUTING -o "$EXT_IFACE" -j MASQUERADE
else
  # Two-layer: no external interface on fw-main; it routes outbound to the
  # upstream firewall (fw-isp) and MASQUERADEs toward it (egress leaves via the
  # internal-facing interface, so there is no single WAN interface to scope to).
  ip route add default via 192.168.0.1
  # Protected↔protected (dmz/app/secure ↔ each other, all in 10/8) is NOT NAT'd —
  # a real firewall routes between its segmented zones without NAT, preserving the
  # client source so the dmz-resident resolver can serve source-based split-horizon
  # (ISS-0156). Only protected↔internal and egress get MASQUERADE'd below. Without
  # this RETURN, app→dmz and internal→dmz would both be SNAT'd to the dmz gateway
  # and become indistinguishable (confirmed via live probe).
  iptables -t nat -A POSTROUTING -s 10.0.0.0/8 -d 10.0.0.0/8 -j RETURN
  iptables -t nat -A POSTROUTING -j MASQUERADE
fi

# DNS
echo "nameserver 100.100.0.1" > /etc/resolv.conf

echo "fw-main ready"
sleep infinity
