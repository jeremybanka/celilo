---
- name: Deploy npm-cache-node
  hosts: npm-cache-node
  become: true
  gather_facts: true

  roles:
    - role: npm-cache-node
