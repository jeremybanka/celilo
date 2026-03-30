#!/bin/bash
# E2E target machine boot setup: routing, DNS, SSH keys.
# Runs as a systemd oneshot service at boot.
# GATEWAY is set via /etc/e2e-gateway environment file.
set -e

GATEWAY="${GATEWAY:?GATEWAY not set in /etc/e2e-gateway}"

# SSH keys
mkdir -p /root/.ssh
cp /ssh-keys/authorized_keys /root/.ssh/authorized_keys
chmod 700 /root/.ssh
chmod 600 /root/.ssh/authorized_keys

# Routing
ip route del default 2>/dev/null || true
ip route add default via "$GATEWAY"

# DNS
echo "nameserver 100.100.0.1" > /etc/resolv.conf

echo "Target machine ready: $(hostname)"
