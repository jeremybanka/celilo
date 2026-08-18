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
    celilo_install_browser: $self:install_browser
    celilo_playwright_version: "$self:playwright_version"
    # Provenance for the browser descriptor. A literal because no template
    # prefix exposes a module's own version ($self: resolves module CONFIG),
    # and plumbing one through the generator to stamp a JSON field is not
    # worth the blast radius. Kept honest by the drift test in
    # apps/celilo/src/system/browser-provisioning.test.ts.
    celilo_mgmt_version: "0.5.0"

  roles:
    - role: celilo-mgmt
