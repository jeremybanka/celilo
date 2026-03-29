#!/bin/bash
set -e

# Generate SSH keys if needed
/config/ssh/generate-keys.sh /ssh-keys

# Set up SSH
mkdir -p /root/.ssh
cp /ssh-keys/id_ed25519 /root/.ssh/id_ed25519
cp /ssh-keys/id_ed25519.pub /root/.ssh/id_ed25519.pub
chmod 700 /root/.ssh
chmod 600 /root/.ssh/id_ed25519
# Accept all host keys automatically
echo "StrictHostKeyChecking no" > /root/.ssh/config
echo "UserKnownHostsFile /dev/null" >> /root/.ssh/config
chmod 600 /root/.ssh/config

# Routing
ip route del default 2>/dev/null || true
ip route add default via 192.168.0.1           # Internet via fw-isp
ip route add 10.0.10.0/24 via 192.168.0.254    # dmz via fw-main
ip route add 10.0.20.0/24 via 192.168.0.254    # app via fw-main
ip route add 10.0.30.0/24 via 192.168.0.254    # secure via fw-main

# DNS — use the simulated resolver
echo "nameserver 1.1.1.1" > /etc/resolv.conf

# Install conductor dependencies (cached in named volume)
cd /conductor/backend
if [ ! -d node_modules ]; then
  bun install
fi

echo "Management machine ready"
sleep infinity
