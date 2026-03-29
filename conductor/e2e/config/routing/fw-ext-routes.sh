#!/bin/bash
set -e

# Routing
ip route del default 2>/dev/null || true
# No default route — this is the edge router
ip route add 192.168.0.0/24 via 1.1.1.100     # Internal via fw-isp
ip route add 10.0.10.0/24 via 1.1.1.100       # dmz via fw-isp
ip route add 10.0.20.0/24 via 1.1.1.100       # app via fw-isp
ip route add 10.0.30.0/24 via 1.1.1.100       # secure via fw-isp

# Enable forwarding
echo 1 > /proc/sys/net/ipv4/ip_forward

# NAT/forward between isp-external and internet-external
iptables -t nat -A POSTROUTING -j MASQUERADE
iptables -P FORWARD ACCEPT

# DNS
echo "nameserver 1.1.1.1" > /etc/resolv.conf

echo "fw-ext ready"
sleep infinity
