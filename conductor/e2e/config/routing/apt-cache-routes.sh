#!/bin/bash
set -e

# The apt-cache container has two interfaces:
# - internet-external (100.64.0.x): reachable by simulated machines
# - real-internet: has masquerade enabled for actual internet access
#
# Default route must go via the real-internet bridge (for package downloads).
# Simulated machines reach us on 100.64.0.2:3142.

# Fix default route: use real-internet bridge for outbound traffic
# Docker defaults to the first network's gateway, but we need the
# real-internet network which has masquerade enabled.
ip route del default 2>/dev/null || true
ip route add default via 172.30.0.1

# Start apt-cacher-ng
/usr/sbin/apt-cacher-ng -c /etc/apt-cacher-ng

echo "apt-cache ready on port 3142"
sleep infinity
