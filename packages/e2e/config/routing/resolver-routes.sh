#!/bin/bash
set -e

# Routing: default via real-internet bridge for DNS forwarding to real upstream
ip route del default 2>/dev/null || true
ip route add default via 172.30.0.1

# Keep route to simulated internet services via fw-ext
ip route add 100.64.0.0/24 via 100.100.0.101

# Start unbound
/usr/sbin/unbound -d &

echo "comcast-resolver ready"
sleep infinity
