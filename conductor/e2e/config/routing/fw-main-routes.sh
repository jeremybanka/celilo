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
ip route add default via 192.168.0.1    # Internet via fw-isp

# Enable forwarding (also set via sysctl in docker-compose)
echo 1 > /proc/sys/net/ipv4/ip_forward

# NAT for outbound traffic from dmz/app/secure → internet
# Find the internal network interface (192.168.0.x)
INTERNAL_IF=$(ip -o addr show | grep '192\.168\.0\.254' | awk '{print $2}')
iptables -t nat -A POSTROUTING -o "$INTERNAL_IF" -j MASQUERADE

# Allow forwarding by default (conductor's iptables module will manage real rules)
iptables -P FORWARD ACCEPT

# DNS
echo "nameserver 1.1.1.1" > /etc/resolv.conf

echo "fw-main ready"
sleep infinity
