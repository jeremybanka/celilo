#!/bin/bash
# E2E target machine boot setup: routing, DNS, SSH keys.
# Runs as a systemd oneshot service at boot.
# GATEWAY is set via environment variable from docker-compose.
set -e

GATEWAY="${GATEWAY:?GATEWAY not set}"

# Wait for SSH keys (management container generates them)
echo "Waiting for SSH keys..."
for i in $(seq 1 30); do
  if [ -f /ssh-keys/authorized_keys ]; then
    break
  fi
  sleep 1
done

if [ ! -f /ssh-keys/authorized_keys ]; then
  echo "ERROR: SSH keys not found after 30s"
  exit 1
fi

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

# Pre-warm apt cache before reporting "ready". Direct upstream (no
# apt-cacher-ng) is less forgiving: the very first Ansible apt-update
# was returning success with partially-fetched indexes (universe
# missing), making "apt install knot" fail with "No package matching
# 'knot' is available". Running update here, *before* the
# target-setup service completes, guarantees Ansible finds populated
# lists when it later connects via SSH.
echo "Pre-warming apt cache..."
for attempt in 1 2 3; do
  if apt-get update -qq; then
    echo "apt-cache ready (attempt $attempt)"
    break
  fi
  echo "apt-update attempt $attempt failed, retrying in 5s..."
  sleep 5
done

echo "Target machine ready: $(hostname)"
