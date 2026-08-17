---
- name: Deploy the fleet-only Caddy ingress
  hosts: caddy-internal
  become: true
  gather_facts: true

  vars:
    caddy_install_path: /usr/bin/caddy
    caddy_config_dir: /etc/caddy
    caddy_data_dir: /var/lib/caddy
    caddy_web_root: /srv/www
    caddy_user: caddy
    caddy_group: caddy
    # No acme_email and no acme_ca: this ingress never talks to an ACME server.
    # Its certificates come from Caddy's own local CA (`tls internal`), which
    # the on_install hook writes into the real Caddyfile.

  roles:
    - role: caddy
