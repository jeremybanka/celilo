---
- name: Deploy Internal DNS Secondary (Knot + Unbound)
  hosts: knot-unbound-secondary
  become: true

  roles:
    - dns_secondary
