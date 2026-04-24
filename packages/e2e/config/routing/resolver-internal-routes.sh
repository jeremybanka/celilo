#!/bin/bash
set -e

# CADDY_IP: IP of the caddy container in the DMZ (default 10.0.10.10).
# All iamtheinternet.org queries resolve to this IP so management can reach
# caddy directly without hairpin NAT through the external interface.
CADDY_IP="${CADDY_IP:-10.0.10.10}"

# DOMAIN: primary e2e test domain (default iamtheinternet.org)
DOMAIN="${DOMAIN:-iamtheinternet.org}"

# Routing — reach comcast-resolver (100.100.0.1) via fw-main or fw-isp.
# DEFAULT_GATEWAY is set by docker-compose from the topology config.
GATEWAY="${DEFAULT_GATEWAY:-192.168.0.254}"
ip route del default 2>/dev/null || true
ip route add default via "$GATEWAY"

# Generate unbound config with split-horizon for the test domain.
# local-zone "redirect" returns the single A record for ALL names under
# the zone (including subdomains), so every hostname in the test domain
# reaches caddy which then reverse-proxies to the correct backend.
cat > /etc/unbound/unbound.conf << EOF
server:
    interface: 0.0.0.0
    access-control: 0.0.0.0/0 allow
    cache-min-ttl: 0
    cache-max-ttl: 60
    verbosity: 1
    do-daemonize: no
    do-not-query-localhost: no

    # Split-horizon: resolve the test domain to caddy's internal DMZ IP.
    # This lets the management container reach caddy via a direct route
    # instead of going out through the external interface (hairpin NAT).
    local-zone: "${DOMAIN}." redirect
    local-data: "${DOMAIN}. IN A ${CADDY_IP}"

    # Mirror the public resolver's simulated endpoint overrides so that
    # management uses Pebble for ACME and the e2e registry for modules.
    local-data: "acme-v02.api.letsencrypt.org. IN A 100.64.0.100"
    local-data: "acme-staging-v02.api.letsencrypt.org. IN A 100.64.0.100"
    local-data: "celilo.computer. IN A 100.64.0.56"

forward-zone:
    name: "."
    forward-addr: 100.100.0.1
EOF

/usr/sbin/unbound -d &

echo "internal resolver ready (${DOMAIN} -> ${CADDY_IP})"
sleep infinity
