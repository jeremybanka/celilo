---
- name: Deploy LunaCycle application server
  hosts: lunacycle
  become: true
  gather_facts: true

  vars:
    app_port: "$self:app_port"
    lunacycle_user: lunacycle
    lunacycle_group: lunacycle
    lunacycle_data_dir: /var/lib/lunacycle
    lunacycle_install_dir: /opt/lunacycle

  roles:
    - role: lunacycle
