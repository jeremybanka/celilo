#!/bin/bash
set -e

# Routing
ip route del default 2>/dev/null || true
# Default route via real-internet bridge (for Squid outbound to real internet)
ip route add default via 172.30.0.1
# Internal subnets via fw-isp
ip route add 192.168.0.0/24 via 100.100.0.100     # Internal via fw-isp
ip route add 10.0.10.0/24 via 100.100.0.100       # dmz via fw-isp
ip route add 10.0.20.0/24 via 100.100.0.100       # app via fw-isp
ip route add 10.0.30.0/24 via 100.100.0.100       # secure via fw-isp

# IP forwarding is set via sysctls in docker-compose

# NAT/forward between isp-external and internet-external
iptables -t nat -A POSTROUTING -j MASQUERADE
iptables -P FORWARD ACCEPT

# Start Squid transparent proxy (runs on fw-ext itself)
rm -f /run/squid.pid
squid -N -f /etc/squid/squid.conf &

# Transparent proxy: REDIRECT HTTP/HTTPS from isp-external to local Squid
# Exception: traffic to simulated services (100.64.0.0/24) passes through directly
ISP_IFACE=$(ip -o addr show | grep '100.100.0.101' | awk '{print $2}')
iptables -t nat -A PREROUTING -i "$ISP_IFACE" -p tcp --dport 80 ! -d 100.64.0.0/24 -j REDIRECT --to-port 3128
iptables -t nat -A PREROUTING -i "$ISP_IFACE" -p tcp --dport 443 ! -d 100.64.0.0/24 -j REDIRECT --to-port 3129

# DNS
echo "nameserver 100.100.0.1" > /etc/resolv.conf

echo "fw-ext ready (with transparent HTTPS proxy)"
sleep infinity
