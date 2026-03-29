#!/bin/bash
set -e

# The apt-cache container has two interfaces:
# - internet-external (100.64.0.x): reachable by simulated machines
# - real-internet: has masquerade enabled for actual internet access
#
# Default route goes via the real-internet bridge (for package downloads).
# Simulated machines reach us on 100.64.0.2:3142.

# Start apt-cacher-ng
/usr/sbin/apt-cacher-ng -c /etc/apt-cacher-ng

echo "apt-cache ready on port 3142"
sleep infinity
