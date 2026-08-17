---
- name: Deploy WireGuard Client Manager
  hosts: wireguard-manager
  become: true
  gather_facts: true

  roles:
    - role: wireguard-manager
