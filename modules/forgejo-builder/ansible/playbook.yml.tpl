---
- name: Deploy Forgejo Builder
  hosts: forgejo-builder
  become: true
  gather_facts: true

  vars:
    runner_version: "$self:runner_version"
    runner_name: "$self:runner_name"
    runner_labels: "$self:labels"
    runner_concurrency: $self:concurrency

  roles:
    - role: forgejo_builder
