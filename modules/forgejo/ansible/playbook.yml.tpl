---
- name: Deploy Forgejo
  hosts: forgejo
  become: true
  gather_facts: true

  vars:
    forgejo_version: "$self:forgejo_version"
    forgejo_fqdn: "$self:forgejo_fqdn"
    forgejo_admin_email: "$self:admin_email"
    forgejo_admin_username: "$self:admin_username"
    ssh_external_port: $self:ssh_external_port
    # ISS-0095: pin auth.<domain> → caddy's DMZ ingress in /etc/hosts so the
    # server-side OIDC back-channel reaches the reverse proxy from the app zone
    # without the shared resolver (which answers natIp, unroutable from here).
    idp_auth_url: "$self:idp_auth_url"
    idp_dmz_ip: "$self:idp_dmz_ip"
    # forgejo_secret_key, forgejo_internal_token, forgejo_lfs_jwt_secret
    # come straight from group_vars/all/secrets.yml (ansible auto-loads
    # it) — the manifest names match what the role references, so no
    # aliasing here. Aliasing them as `key: "{{ key }}"` produces a
    # self-referencing var and trips Ansible's recursive-loop detector.
    #
    # bootstrap_admin_password DOES need an alias because the role
    # uses the prefixed name `forgejo_bootstrap_admin_password`.
    forgejo_bootstrap_admin_password: "$secret:bootstrap_admin_password"

  roles:
    - role: forgejo
