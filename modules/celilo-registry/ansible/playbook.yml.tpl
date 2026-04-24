---
- name: Deploy Celilo Registry
  hosts: celilo-registry
  become: true
  gather_facts: true

  roles:
    - role: celilo-registry
