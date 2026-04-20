---
- name: Deploy Internal DNS (Knot + Unbound)
  hosts: knot-unbound-internal
  become: true

  vars_files:
    - secrets.yml

  roles:
    - dns_internal
