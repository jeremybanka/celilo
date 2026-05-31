---
- name: Deploy celilo apt repository
  hosts: celilo-apt-repo
  become: true
  gather_facts: true

  vars:
    celilo_apt_repo_root: /var/celilo-apt-repo
    celilo_apt_repo_user: celilo-apt
    celilo_apt_repo_internal_port: "$self:internal_port"
    celilo_apt_repo_hostname: "$self:hostname"
    celilo_apt_repo_gpg_private_key: "$secret:gpg_private_key"
    celilo_apt_repo_upload_token: "$secret:upload_token"

  roles:
    - role: celilo-apt-repo
