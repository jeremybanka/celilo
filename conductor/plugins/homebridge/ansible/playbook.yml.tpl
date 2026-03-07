---
- name: Deploy Homebridge IoT Hub
  hosts: homebridge
  become: true

  vars_files:
    - inventory/secrets.yml

  roles:
    - homebridge
