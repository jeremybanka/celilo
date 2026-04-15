#!/bin/bash
set -e

# Route through fw-ext to reach isp-external (where comcast-resolver lives)
ip route del default 2>/dev/null || true
ip route add default via 100.64.0.1

echo "pebble starting"
exec pebble "$@"
