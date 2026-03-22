---
- name: Deploy Caddy reverse proxy
  hosts: caddy
  become: true
  gather_facts: true

  vars:
    caddy_version: "custom"
    caddy_binary_path: ~/caddy-build/caddy-linux-amd64
    caddy_install_path: /usr/bin/caddy
    caddy_config_dir: /etc/caddy
    caddy_data_dir: /var/lib/caddy
    caddy_user: caddy
    caddy_group: caddy
    hostname: "$self:hostname"
    primary_domain: "$self:primary_domain"
    email: "$self:email"
    dns_server_ip: "$capability:dns_external.server.ip.primary"
    tsig_key_name: "$capability:dns_external.tsig.key_name"
    tsig_algorithm: "$capability:dns_external.tsig.algorithm"
    tsig_secret: "$capability:dns_external.secret.tsig"

  roles:
    - role: caddy
