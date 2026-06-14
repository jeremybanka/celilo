---
- name: Deploy Forgejo Runner
  hosts: forgejo-runner
  become: true
  gather_facts: true

  vars:
    runner_version: "$self:runner_version"
    runner_name: "$self:runner_name"
    runner_labels: "$self:labels"
    runner_concurrency: $self:concurrency
    runner_profile: "$self:profile"

  roles:
    - role: forgejo_runner
