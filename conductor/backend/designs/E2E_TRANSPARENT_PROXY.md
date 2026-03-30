# E2E Transparent HTTPS Proxy (Squid SSL Bump)

## Context

The E2E test network simulates a complete internet with its own DNS hierarchy, but target machines can't install software from real package repos (e.g., `dl.cloudsmith.io` for Caddy) because:

1. The simulated DNS (comcast-resolver) only knows about simulated domains
2. There's no outbound path from the simulated network to the real internet

The apt-cache proxy handles HTTP apt traffic by bridging to `real-internet`, but direct HTTPS `curl` commands (like those in Ansible roles) have no path out.

## Design

Two changes working together:

### 1. DNS: Stub zones + real forwarding

Currently, Unbound uses root hints pointing to the simulated root-dns, which only knows about simulated TLDs. Unknown domains return NXDOMAIN.

**Fix:** Replace root-hints-based resolution with a hybrid approach:
- **Stub zones** for simulated domains → route to simulated DNS servers
- **Forward zone** for everything else → route to real DNS via `real-internet` bridge

```
# Simulated domains → simulated DNS
stub-zone:
    name: "iamtheinternet.org."
    stub-addr: 100.64.0.55    # namecheap-dns

stub-zone:
    name: "letsencrypt.org."
    stub-addr: 100.64.0.54    # tld-dns (ACME interception)

stub-zone:
    name: "park-your-domain.com."
    stub-addr: 100.64.0.55    # namecheap-dns

# Everything else → real DNS
forward-zone:
    name: "."
    forward-addr: 172.30.0.1  # Docker bridge gateway → host DNS
```

This means `dl.cloudsmith.io` resolves via real DNS, while `acme-v02.api.letsencrypt.org` still resolves to Pebble (100.64.0.100).

**Requires:** Adding comcast-resolver to the `real-internet` network so it can reach the Docker bridge gateway for forwarding.

### 2. Squid: Transparent MITM proxy

New container `forward-proxy` on `internet-external` (100.64.0.3) + `real-internet` (172.30.0.3).

**Traffic flow for caddy (10.0.10.10) fetching `https://dl.cloudsmith.io`:**
```
1. caddy resolves dl.cloudsmith.io → real IP (e.g., 151.101.194.133)
   (via comcast-resolver → forward to real DNS)

2. caddy connects to 151.101.194.133:443
   → fw-main (10.0.10.1) forwards
   → fw-isp (192.168.0.1) forwards
   → fw-ext (100.100.0.101) receives on isp-external interface

3. fw-ext iptables DNAT rule:
   -A PREROUTING -i eth0 -p tcp --dport 443 ! -d 100.64.0.0/24 -j DNAT --to 100.64.0.3:3129
   (exception for simulated service IPs — Pebble, namecheap-dns, etc.)

4. Squid receives connection, reads SNI hostname (dl.cloudsmith.io)
5. Squid resolves dl.cloudsmith.io via real DNS (real-internet bridge)
6. Squid connects to real dl.cloudsmith.io, fetches content
7. Squid presents response using its own CA cert (ssl_bump)
8. caddy trusts Squid's CA (pre-installed) → success
```

**Traffic flow for caddy accessing Pebble (100.64.0.100:443):**
```
1. caddy resolves acme-v02.api.letsencrypt.org → 100.64.0.100
   (via comcast-resolver → stub zone → tld-dns)

2. caddy connects to 100.64.0.100:443
   → fw-main → fw-isp → fw-ext

3. fw-ext DNAT rule does NOT match (destination is 100.64.0.0/24)
   → traffic passes through normally to Pebble

4. Pebble handles ACME as usual — no MITM
```

### Squid Configuration

```
# Transparent HTTPS interception
http_port 3128 intercept
https_port 3129 intercept ssl-bump \
    cert=/etc/squid/ssl/squid-ca.pem \
    generate-host-certificates=on \
    dynamic_cert_mem_cache_size=4MB

# SSL bump everything
acl step1 at_step SslBump1
ssl_bump peek step1
ssl_bump bump all

# Cache settings
cache_dir ufs /var/spool/squid 100 16 256
maximum_object_size 512 MB

# Allow all (internal network)
acl localnet src 0.0.0.0/0
http_access allow localnet
```

### CA Certificate Distribution

Generate the Squid CA cert at Docker build time (deterministic). Copy it into every Dockerfile that needs TLS:

- `Dockerfile.target-machine` — Ansible targets that `curl` from the internet
- `Dockerfile.management` — management machine that may also need internet HTTPS
- `Dockerfile.firewall` — fw-main may need packages
- `Dockerfile.greenwave-sim` — fw-isp may need packages

Same pattern already used for Pebble's CA cert (per the design doc).

### fw-ext Changes

Add DNAT rules in `fw-ext-routes.sh`:
```bash
# Redirect HTTP/HTTPS from isp-external to Squid, except simulated services
iptables -t nat -A PREROUTING -i eth0 -p tcp --dport 80 ! -d 100.64.0.0/24 -j DNAT --to 100.64.0.3:3128
iptables -t nat -A PREROUTING -i eth0 -p tcp --dport 443 ! -d 100.64.0.0/24 -j DNAT --to 100.64.0.3:3129
```

### Docker-compose Changes

```yaml
forward-proxy:
  build:
    context: .
    dockerfile: docker/Dockerfile.forward-proxy
  networks:
    internet-external:
      ipv4_address: 100.64.0.3
    real-internet:
      ipv4_address: 172.30.0.3
  cap_add:
    - NET_ADMIN
  restart: unless-stopped

comcast-resolver:
  # Add real-internet network for DNS forwarding
  networks:
    isp-external:
      ipv4_address: 100.100.0.1
    real-internet:
      ipv4_address: 172.30.0.4
```

### apt-cache: Keep or Remove?

The apt-cache (apt-cacher-ng) could be removed since Squid can cache apt packages too. But apt-cacher-ng is purpose-built for apt and more efficient at it. Recommendation: **keep apt-cache** for apt traffic, use Squid for everything else. The apt proxy config on machines (`Acquire::http::Proxy`) routes apt through apt-cache directly, bypassing Squid.

## New Files

- `docker/Dockerfile.forward-proxy` — Squid with ssl_bump
- `config/proxy/squid.conf` — Squid configuration
- `config/proxy/generate-ca.sh` — Generate Squid CA cert at build time

## Modified Files

- `config/resolver/unbound.conf` — Stub zones + forward zone
- `config/routing/fw-ext-routes.sh` — DNAT rules
- `docker-compose.yml` (via generator) — New container + resolver network
- `docker/Dockerfile.target-machine` — Install Squid CA
- `docker/Dockerfile.management` — Install Squid CA
- `docker/Dockerfile.firewall` — Install Squid CA
- `docker/Dockerfile.greenwave-sim` — Install Squid CA
- `src/docker-compose-generator.ts` — Add forward-proxy container
