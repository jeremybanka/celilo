#!/bin/bash
set -e

# Route outbound traffic via real-internet bridge
ip route del default 2>/dev/null || true
ip route add default via 172.30.0.1

rm -f /run/squid.pid

# Initialize the cache swap directories before starting Squid. The image's
# build-time `squid -z` can leave an INCOMPLETE L1/L2 set (observed: 00–0C
# present, 0D–0F missing); on a fresh container Squid then FATALs with "Failed
# to verify one of the swap directories" and exits. With Squid dead, the
# transparent-proxy REDIRECT (:80→3128, :443→3129) forwards every apt fetch to
# a closed port → "connection refused" — which surfaced as flaky, non-warming
# `apt install` failures during module deploys (e.g. knot). `squid -z` is
# idempotent (creates only missing dirs) and synchronous, so running it here
# guarantees a complete swap tree regardless of image state.
squid -z -f /etc/squid/squid.conf

echo "forward-proxy ready on ports 3128 (HTTP) / 3129 (HTTPS)"
exec squid -N -f /etc/squid/squid.conf
