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

# Fetch Pebble's runtime ACME root CA (Pebble generates a fresh root
# at each startup; the static pebble-ca.crt baked into the image only
# signs Pebble's own API). Without this, deployed apps that need to
# verify peer TLS certs issued by Pebble (e.g. forgejo's OIDC
# auto-discovery hitting authentik through caddy) fail with
# "certificate signed by unknown authority".
#
# BACKGROUNDED to keep target-setup's wall-clock low — the cele2e
# harness only waits 60s for `systemctl is-active target-setup`, and
# foreground curl+update-ca-certificates adds ~8s which (combined
# with apt-cache pre-warm below) pushes total boot to ~47s. With
# baseline dockerd init at 25-35s, that's right against the budget
# and intermittently exceeds it. Background here is safe because
# Ansible doesn't reach OIDC-validating steps for several minutes
# after SSH-ready; the fetch loop has finished long before. Mirrors
# the equivalent block in fw-ext-routes.sh.
(
  echo "Waiting for Pebble ACME root CA..."
  for i in $(seq 1 60); do
    if curl -sk https://100.64.0.100:15000/roots/0 -o /usr/local/share/ca-certificates/pebble-acme-root.crt 2>/dev/null; then
      if [ -s /usr/local/share/ca-certificates/pebble-acme-root.crt ]; then
        update-ca-certificates 2>/dev/null
        echo "Pebble ACME root CA installed"
        break
      fi
    fi
    sleep 2
  done
) &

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
