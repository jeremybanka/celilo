# justfile
# Run from repo root: infra/
# Requires: bash, sudo privileges for setup target
#
# Node Selection:
#   By default, deploys to the node specified in terraform/dns/terraform.tfvars
#   To deploy to a different node, override with environment variable:
#     TF_VAR_node_name=node1 just deploy-dns

export TF_IN_AUTOMATION := "1"

# ---- Paths ----
TF_DIR := "terraform/dns"
ANSIBLE_DIR := "ansible"
INV := "{{ANSIBLE_DIR}}/inventories/prod/hosts.ini"

# Optional: customize python venv location
VENV := ".venv"

# ---- Helpers ----
default:
	@just --list

# 1) installation/setup of the management machine
setup:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Installing base OS packages =="
	sudo apt-get update
	sudo apt-get install -y \
		ca-certificates curl gnupg lsb-release \
		git jq make \
		python3 python3-venv python3-pip pipx \
		dnsutils \
		openssh-client

	echo "== Installing just (if missing) =="
	# It's fine to attempt install even if present; apt will no-op.
	sudo apt-get install -y just || true

	echo "== Installing Terraform =="
	# Prefer HashiCorp apt repo for current versions; fallback to Ubuntu package if needed.
	if ! command -v terraform >/dev/null 2>&1; then
		if ! apt-cache policy terraform | grep -q Candidate; then
			echo "Terraform not in current apt cache; adding HashiCorp repo..."
			sudo install -m 0755 -d /etc/apt/keyrings
			curl -fsSL https://apt.releases.hashicorp.com/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/hashicorp.gpg
			echo "deb [signed-by=/etc/apt/keyrings/hashicorp.gpg] https://apt.releases.hashicorp.com $(lsb_release -cs) main" \
				| sudo tee /etc/apt/sources.list.d/hashicorp.list >/dev/null
			sudo apt-get update
		fi
		sudo apt-get install -y terraform
	fi

	echo "== Creating python venv and installing Ansible tooling =="
	if [ ! -d "{{VENV}}" ]; then
		python3 -m venv "{{VENV}}"
	fi

	"{{VENV}}/bin/pip" install -U pip wheel
	"{{VENV}}/bin/pip" install -U \
		ansible \
		ansible-lint \
		molecule \
		"molecule-plugins[docker]" \
		pytest

	echo "== Verifying installs =="
	terraform version
	"{{VENV}}/bin/ansible" --version
	"{{VENV}}/bin/molecule" --version
	docker --version || echo "Note: docker not found; molecule docker driver will fail until docker is installed."

	echo "== Done =="
	echo "Tip: 'source {{VENV}}/bin/activate' to use ansible/molecule from your shell."

# Optional helper if you want docker for Molecule on the management host
install-docker:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Installing Docker Engine (Ubuntu packages) =="
	sudo apt-get update
	sudo apt-get install -y docker.io
	sudo usermod -aG docker "$USER"
	echo "Log out / log in to pick up docker group membership."

# 3) molecule-test
molecule-test:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Molecule test for knot_authoritative =="
	cd "{{ANSIBLE_DIR}}"
	"../{{VENV}}/bin/molecule" test -s knot_authoritative

# 2) deploy-dns: terraform + ansible deploy
deploy-dns: tf-init tf-apply ansible-dns

tf-init:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== terraform init =="
	cd "{{TF_DIR}}"
	terraform init

tf-validate:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== terraform validate =="
	cd "{{TF_DIR}}"
	terraform validate

tf-lint:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== terraform lint =="
	cd "{{TF_DIR}}"
	tflint --init
	tflint

tf-plan:
	#!/usr/bin/env bash
	set -euo pipefail

	if [ -f .proxmox-api.env ]; then
		source .proxmox-api.env
	fi

	echo "== terraform plan =="
	cd "{{TF_DIR}}"
	terraform plan

tf-apply:
	#!/usr/bin/env bash
	set -euo pipefail

	if [ -f .proxmox-api.env ]; then
		source .proxmox-api.env
	fi

	echo "== terraform apply =="
	cd "{{TF_DIR}}"
	TF_LOG=INFO terraform apply -auto-approve

tf-destroy:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== terraform destroy =="
	cd "{{TF_DIR}}"
	terraform destroy

ansible-dns:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== ansible playbook: dns.yml =="
	cd "{{ANSIBLE_DIR}}"
	"../{{VENV}}/bin/ansible-playbook" -i "{{INV}}" playbooks/dns.yml

ansible-lint:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== ansible-lint =="
	cd "{{ANSIBLE_DIR}}"
	"../{{VENV}}/bin/ansible-lint"

# 4) integration-test: uses terraform outputs + script
integration-test:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== integration test =="
	ext_ip="$(cd "{{TF_DIR}}" && terraform output -raw dns_ext_ip)"
	int_ip="$(cd "{{TF_DIR}}" && terraform output -raw dns_int_ip)"
	echo "dns-ext: $ext_ip"
	echo "dns-int: $int_ip"
	bash "{{ANSIBLE_DIR}}/tests/integration/dns_verify.sh" "$ext_ip" "$int_ip"

# Convenience: run the whole pipeline
check: tf-validate tf-lint ansible-lint molecule-test
