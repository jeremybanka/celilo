---
- name: Deploy celilo management server
  hosts: celilo-mgmt
  become: true
  gather_facts: true

  vars:
    celilo_db_path: "$self:db_path"
    celilo_event_bus_socket: "$self:event_bus_socket"
    celilo_listen_port: $self:listen_port
    # DNS resolver config and the fleet SSH key are no longer handled by
    # this role — celilo-mgmt's on_install discovers DNS and generates the
    # fleet key after Ansible runs (openspec/specs/progressive-zone-disclosure/spec.md).
    celilo_install_docker: $self:install_docker
    celilo_install_terraform: $self:install_terraform

  roles:
    - role: celilo-mgmt
