#!/bin/bash
set -e

# Route outbound traffic via real-internet bridge
ip route del default 2>/dev/null || true
ip route add default via 172.30.0.1

rm -f /run/squid.pid

echo "forward-proxy ready on ports 3128 (HTTP) / 3129 (HTTPS)"
exec squid -N -f /etc/squid/squid.conf
