---
- name: Deploy Celilo canary
  hosts: celilo-canary
  become: true
  gather_facts: false

  vars:
    canary_port: $self:listen_port

  roles:
    - celilo-canary
