---
- name: Deploy Authentik Identity Provider
  hosts: authentik
  become: true
  gather_facts: true

  vars:
    authentik_version: "$self:authentik_version"
    authentik_secret_key: "{{ authentik_secret_key }}"
    authentik_postgres_password: "{{ authentik_postgres_password }}"
    authentik_bootstrap_token: "{{ authentik_bootstrap_token }}"

  roles:
    - role: authentik
