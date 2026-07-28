---
- name: Deploy signal-cli notification transport
  hosts: signal
  become: true
  roles:
    - signal
