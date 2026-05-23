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
    # Secrets are injected by celilo from the encrypted vault at
    # deploy time; the role references them by these var names.
    forgejo_secret_key: "$secret:forgejo_secret_key"
    forgejo_internal_token: "$secret:forgejo_internal_token"
    forgejo_lfs_jwt_secret: "$secret:forgejo_lfs_jwt_secret"
    forgejo_bootstrap_admin_password: "$secret:bootstrap_admin_password"

  roles:
    - role: forgejo
