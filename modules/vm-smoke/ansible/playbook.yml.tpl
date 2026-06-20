---
- name: VM smoke test
  hosts: vm-smoke
  become: true
  gather_facts: true

  roles:
    - role: vm_smoke
