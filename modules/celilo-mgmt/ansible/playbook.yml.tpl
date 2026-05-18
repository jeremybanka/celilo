---
- name: Deploy celilo management server
  hosts: celilo-mgmt
  become: true
  gather_facts: true

  vars:
    celilo_db_path: "$self:db_path"
    celilo_event_bus_socket: "$self:event_bus_socket"
    celilo_listen_port: $self:listen_port
    celilo_dns_primary: "$self:dns_primary"
    celilo_dns_fallback: "$self:dns_fallback"
    celilo_network_dmz_subnet: "$self:network_dmz_subnet"
    celilo_network_app_subnet: "$self:network_app_subnet"
    celilo_network_secure_subnet: "$self:network_secure_subnet"
    celilo_network_internal_subnet: "$self:network_internal_subnet"
    celilo_ssh_public_key: "$self:ssh_public_key"
    celilo_install_docker: $self:install_docker
    celilo_install_terraform: $self:install_terraform

  roles:
    - role: celilo-mgmt
