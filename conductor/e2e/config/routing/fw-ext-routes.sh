#!/bin/bash
set -e

# Routing
ip route del default 2>/dev/null || true
# Default route via real-internet bridge (for Squid outbound to real internet)
ip route add default via 172.30.0.1
# Internal subnets via fw-isp
ip route add 192.168.0.0/24 via 100.100.0.100     # Internal via fw-isp
ip route add 10.0.10.0/24 via 100.100.0.100       # dmz via fw-isp
ip route add 10.0.20.0/24 via 100.100.0.100       # app via fw-isp
ip route add 10.0.30.0/24 via 100.100.0.100       # secure via fw-isp

# IP forwarding is set via sysctls in docker-compose

# NAT/forward between isp-external and internet-external
iptables -t nat -A POSTROUTING -j MASQUERADE
iptables -P FORWARD ACCEPT

# Start Squid transparent proxy (runs on fw-ext itself)
rm -f /run/squid.pid
squid -N -f /etc/squid/squid.conf &

# Transparent proxy: REDIRECT HTTP/HTTPS from isp-external to local Squid
# Exception: traffic to simulated services (100.64.0.0/24) passes through directly
ISP_IFACE=$(ip -o addr show | grep '100.100.0.101' | awk '{print $2}')
iptables -t nat -A PREROUTING -i "$ISP_IFACE" -p tcp --dport 80 ! -d 100.64.0.0/24 -j REDIRECT --to-port 3128
iptables -t nat -A PREROUTING -i "$ISP_IFACE" -p tcp --dport 443 ! -d 100.64.0.0/24 -j REDIRECT --to-port 3129

# DNS
echo "nameserver 100.100.0.1" > /etc/resolv.conf

# Fetch Pebble's runtime ACME root CA (Pebble generates a fresh root at each startup)
# Retry until Pebble is up and responding
echo "Waiting for Pebble ACME root CA..."
(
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

echo "fw-ext ready (with transparent HTTPS proxy)"
sleep infinity
