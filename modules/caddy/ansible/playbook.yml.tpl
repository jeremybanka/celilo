---
- name: Deploy Caddy reverse proxy
  hosts: caddy
  become: true
  gather_facts: true

  vars:
    caddy_install_path: /usr/bin/caddy
    caddy_config_dir: /etc/caddy
    caddy_data_dir: /var/lib/caddy
    caddy_user: caddy
    caddy_group: caddy
    # Ansible seeds a deliberately minimal bootstrap Caddyfile (see
    # Caddyfile.j2) — no TLS site blocks. caddy.scripts/setup-network.ts
    # (on_install) writes the real config and reloads via the admin
    # API once DNAT and DDNS are in place. Until then Caddy is up but
    # has nothing to obtain certs for.
    acme_email: "$self:acme_email"
    acme_ca: "$self:acme_ca"

  roles:
    - role: caddy
