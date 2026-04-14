---
- name: Deploy Technitium DNS Server
  hosts: technitium
  become: true

  vars_files:
    - secrets.yml

  roles:
    - technitium
