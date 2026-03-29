# Namecheap Dynamic DNS Module

Manages DNS A records via Namecheap's Dynamic DNS API. Updates subdomain records
with a simple HTTP call — no browser automation, IP whitelisting, or email access required.

## Setup

Before importing this module, you need to enable Dynamic DNS on your Namecheap domain:

1. Log in at [namecheap.com](https://www.namecheap.com/)
2. Go to **Domain List** > click **Manage** next to your domain
3. Select the **Advanced DNS** tab
4. Scroll to **Dynamic DNS** and toggle it **ON**
5. A **Dynamic DNS Password** will appear — copy it

You'll enter this password when configuring the module with `conductor module config namecheap`.

For more details, see [Namecheap's Dynamic DNS guide](https://www.namecheap.com/support/knowledgebase/article.aspx/36/11/how-do-i-start-using-dynamic-dns/).

## Configuration

| Setting | Description | Source |
|---------|-------------|--------|
| `primary_domain` | Your domain (e.g., `example.com`) | Derived from system config |
| `ddns_password` | Dynamic DNS password from step 5 above | Secret (user-provided) |

## Capability: dns_registrar

This module provides the `dns_registrar` capability with a `register_host` function.

Other modules (e.g., caddy) can request DNS registration:
- **Input:** `host` (subdomain like `www`), optionally `ip` (target IP address)
- **Output:** `registered_ip` (the IP that was set)

If `ip` is omitted, Namecheap automatically uses the source IP of the request.
This means consuming modules don't need to know their own public IP.

## How It Works

The module calls Namecheap's Dynamic DNS endpoint:

```
https://dynamicdns.park-your-domain.com/update?host=www&domain=example.com&password=<pw>
```

This updates the A record for `www.example.com` to point to the caller's public IP.
An explicit `&ip=1.2.3.4` can be appended to override the auto-detected IP.

## Migrating from namecheap-api

The previous `namecheap-api` module (archived in `modules/archive/namecheap-api/`) used
browser automation with Playwright to manage the full Namecheap API. This module replaces
it with the simpler Dynamic DNS approach. If you need full API access (custom nameservers,
glue records, etc.), the archived module is still available.
