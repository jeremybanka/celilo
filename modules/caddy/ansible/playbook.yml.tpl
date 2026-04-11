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
    hostname: "$self:hostname"
    primary_domain: "$self:primary_domain"
    acme_email: "$self:acme_email"
    acme_ca: "$self:acme_ca"

  roles:
    - role: caddy
