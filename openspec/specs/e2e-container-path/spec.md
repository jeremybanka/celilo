# E2E Container-Service Deploy Path

## Purpose

The e2e rig must exercise the path production actually takes. A module deployed
onto a machine-pool entry never renders its `terraform/main.tf.tpl` — celilo
reports "Terraform skipped (using existing machine)" — so a suite built that way
cannot fail on a Terraform template defect no matter how thorough its assertions
are. Production selects a `container_service` and runs the template for real.

This capability defines what the rig's Proxmox simulator must provide so that a
container-service deploy in the rig is a real provisioning path: a host that
exists at the address IPAM allocated, reachable over SSH so Ansible configures it,
recorded in `module_systems`. It also pins the one allocation that must survive
regeneration, the DNS-ingress address, because the resolver's firewall DNAT
points at it.

## Requirements

### Requirement: The e2e rig exercises the container-service deploy path

The e2e rig SHALL be able to deploy a module onto a `container_service`, not only onto the
machine pool, so that the Proxmox provisioning path is gated by a test rather than by review.

#### Scenario: A module deploys through a container service

- **WHEN** a module is deployed onto a configured Proxmox container service in the rig
- **THEN** infrastructure SHALL be provisioned at the address celilo's IPAM allocated
- **AND** the resulting host SHALL be reachable over SSH, so Ansible configures it for real
- **AND** a `module_systems` row SHALL record that address

#### Scenario: A simulated container is a real host, not a success code

- **WHEN** the simulator reports that an LXC was created
- **THEN** a host SHALL exist at the requested address on the requested zone network
- **AND** a deploy that could not actually configure that host SHALL fail

### Requirement: The DNS-ingress reservation is stable across regeneration

`dns_ingress_ip` is allocated from the internal subnet and reserved. Regenerating a module SHALL
reuse the existing reservation rather than allocating a new address, because the resolver's
firewall DNAT points at it and internal clients reach the resolver through that fixed address.

#### Scenario: Regenerating a resolver module does not move its ingress address

- **WHEN** a module declaring a `dns_ingress_ip` infrastructure variable is generated twice
- **THEN** the second generate SHALL reuse the address reserved by the first
- **AND** no additional address SHALL be reserved from the internal subnet
