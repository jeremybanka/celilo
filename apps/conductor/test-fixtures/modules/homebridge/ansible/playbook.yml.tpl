---
- name: Deploy Homebridge IoT Hub
  hosts: homebridge
  become: true

  vars_files:
    - secrets.yml

  roles:
    - homebridge
