#!/bin/bash
#
# Bootstrap management server trust for Pebble CA and DNS
#
# Temporary workaround until internal DNS is deployed.
# Run this once on the management server to:
# 1. Download and trust the Pebble (Let's Encrypt test) CA certificate
# 2. Add a hosts entry for the primary domain pointing to the Caddy DMZ IP
#
# Usage: ./bootstrap-mgmt-trust.sh <pebble_ip> <primary_domain> <caddy_ip>
# Example: ./bootstrap-mgmt-trust.sh 10.0.20.10 iamtheinternet.org 10.0.10.10

set -euo pipefail

PEBBLE_IP="${1:?Usage: $0 <pebble_ip> <primary_domain> <caddy_ip>}"
PRIMARY_DOMAIN="${2:?Usage: $0 <pebble_ip> <primary_domain> <caddy_ip>}"
CADDY_IP="${3:?Usage: $0 <pebble_ip> <primary_domain> <caddy_ip>}"

echo "=== Management Server Trust Bootstrap ==="
echo ""

# Step 1: Download Pebble CA certificate
echo "1. Downloading Pebble CA from https://${PEBBLE_IP}:15000/roots/0 ..."
curl -sk "https://${PEBBLE_IP}:15000/roots/0" -o /tmp/pebble-ca.pem

if [ ! -s /tmp/pebble-ca.pem ]; then
  echo "ERROR: Failed to download Pebble CA certificate"
  exit 1
fi

echo "   Downloaded successfully"

# Step 2: Install CA to system trust store
echo "2. Installing Pebble CA to system trust store..."
if [ -d /usr/local/share/ca-certificates ]; then
  # Debian/Ubuntu
  sudo cp /tmp/pebble-ca.pem /usr/local/share/ca-certificates/pebble-ca.crt
  sudo update-ca-certificates
elif [ -d /etc/pki/ca-trust/source/anchors ]; then
  # RHEL/CentOS/Fedora
  sudo cp /tmp/pebble-ca.pem /etc/pki/ca-trust/source/anchors/pebble-ca.pem
  sudo update-ca-trust
else
  echo "WARNING: Unknown distro — manually install /tmp/pebble-ca.pem to your CA trust store"
fi

echo "   CA installed"

# Step 3: Add hosts entries
echo "3. Adding hosts entries for ${PRIMARY_DOMAIN}..."

HOSTS_ENTRIES=(
  "${CADDY_IP} www.${PRIMARY_DOMAIN}"
  "${CADDY_IP} auth.${PRIMARY_DOMAIN}"
  "${CADDY_IP} ${PRIMARY_DOMAIN}"
)

for entry in "${HOSTS_ENTRIES[@]}"; do
  hostname=$(echo "$entry" | awk '{print $2}')
  if grep -q "$hostname" /etc/hosts; then
    echo "   ${hostname} already in /etc/hosts, skipping"
  else
    echo "$entry" | sudo tee -a /etc/hosts > /dev/null
    echo "   Added: ${entry}"
  fi
done

echo ""
echo "=== Bootstrap complete ==="
echo ""
echo "You can now run health checks against https://www.${PRIMARY_DOMAIN}"
echo "To undo: remove pebble-ca from CA store and clean /etc/hosts entries"
