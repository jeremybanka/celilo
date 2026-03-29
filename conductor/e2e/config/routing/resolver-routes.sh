#!/bin/bash
set -e

# Routing
ip route del default 2>/dev/null || true
ip route add default via 1.1.1.101    # Internet via fw-ext

# Start unbound
/usr/sbin/unbound -d &

echo "comcast-resolver ready"
sleep infinity
