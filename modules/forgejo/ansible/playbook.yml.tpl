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
