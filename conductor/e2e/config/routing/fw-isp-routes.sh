#!/bin/bash
set -e

# SSH setup
mkdir -p /root/.ssh
cp /ssh-keys/authorized_keys /root/.ssh/authorized_keys
chmod 700 /root/.ssh
chmod 600 /root/.ssh/authorized_keys
/usr/sbin/sshd

# Routing
ip route del default 2>/dev/null || true
ip route add default via 1.1.1.101             # Internet via fw-ext
ip route add 10.0.10.0/24 via 192.168.0.254    # dmz via fw-main
ip route add 10.0.20.0/24 via 192.168.0.254    # app via fw-main
ip route add 10.0.30.0/24 via 192.168.0.254    # secure via fw-main

# Enable forwarding
echo 1 > /proc/sys/net/ipv4/ip_forward

# NAT internal → isp-external
ISP_IF=$(ip -o addr show | grep '1\.1\.1\.100' | awk '{print $2}')
iptables -t nat -A POSTROUTING -o "$ISP_IF" -j MASQUERADE
iptables -P FORWARD ACCEPT

# DNS
echo "nameserver 1.1.1.1" > /etc/resolv.conf

# Start greenwave simulator (will be added in Phase 4)
if [ -f /simulator/server.ts ]; then
  cd /simulator && bun run server.ts &
fi

echo "fw-isp ready"
sleep infinity
