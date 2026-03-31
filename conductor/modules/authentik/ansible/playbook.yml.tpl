---
- name: Deploy Authentik Identity Provider
  hosts: authentik
  become: true
  gather_facts: true

  vars_files:
    - secrets.yml

  vars:
    authentik_version: "$self:authentik_version"

  roles:
    - role: authentik
