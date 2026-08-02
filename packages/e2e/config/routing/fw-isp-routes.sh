#!/bin/bash
set -e

# SSH setup
mkdir -p /root/.ssh
cp /ssh-keys/authorized_keys /root/.ssh/authorized_keys
chmod 700 /root/.ssh
chmod 600 /root/.ssh/authorized_keys
/usr/sbin/sshd

# Routing
ip route del default 2>/dev/null || true
ip route add default via 100.100.0.101            # Internet via fw-ext
ip route add 10.226.10.0/24 via 10.226.1.254       # dmz via fw-main
ip route add 10.226.20.0/24 via 10.226.1.254       # app via fw-main
ip route add 10.226.30.0/24 via 10.226.1.254       # secure via fw-main

# IP forwarding is set via sysctls in docker-compose

# NAT all outbound traffic
iptables -t nat -A POSTROUTING -j MASQUERADE
iptables -P FORWARD ACCEPT

# DNS
echo "nameserver 100.100.0.1" > /etc/resolv.conf

# Start dnsmasq DHCP server on internal network
dnsmasq --conf-dir=/etc/dnsmasq.d --keep-in-foreground --log-facility=- &
echo "dnsmasq DHCP server started"

# Start greenwave simulator
if [ -f /simulator/server.ts ]; then
  cd /simulator && bun run server.ts &
fi

echo "fw-isp ready"
sleep infinity
