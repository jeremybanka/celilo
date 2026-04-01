#!/bin/bash
set -e

# Routing
ip route del default 2>/dev/null || true
ip route add default via 100.64.0.1

# Start knot DNS
/usr/sbin/knotd --config /config/knot.conf --daemonize

# Start DDNS simulator (will be added in Phase 3)
if [ -f /simulator/server.ts ]; then
  cd /simulator && bun run server.ts &
fi

echo "namecheap-dns ready"
sleep infinity
