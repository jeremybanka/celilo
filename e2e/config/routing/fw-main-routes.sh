#!/bin/bash
set -e

# SSH setup
mkdir -p /root/.ssh
cp /ssh-keys/authorized_keys /root/.ssh/authorized_keys
chmod 700 /root/.ssh
chmod 600 /root/.ssh/authorized_keys
/usr/sbin/sshd

# Routing — detect if we have an isp-external interface (direct-internet topology)
ip route del default 2>/dev/null || true
if ip -o addr show | grep -q '100.100.0'; then
  # Direct internet: route via fw-ext on isp-external
  ip route add default via 100.100.0.101
else
  # Default: route via fw-isp on internal
  ip route add default via 192.168.0.1
fi

# IP forwarding is set via sysctls in docker-compose

# NAT all outbound traffic from dmz/app/secure
iptables -t nat -A POSTROUTING -j MASQUERADE
iptables -P FORWARD ACCEPT

# DNS
echo "nameserver 100.100.0.1" > /etc/resolv.conf

echo "fw-main ready"
sleep infinity
