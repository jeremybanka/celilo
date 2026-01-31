# justfile
# Run from repo root: infra/
# Requires: bash, sudo privileges for setup target
#
# Node Selection:
#   By default, deploys to the node specified in terraform/terraform.tfvars
#   To deploy to a different node, override with environment variable:
#     TF_VAR_node_name=node1 just deploy-dns

export TF_IN_AUTOMATION := "1"

# ---- Paths ----
ANSIBLE_DIR := "ansible"
INV := "inventory/hosts.ini"

# Optional: customize python venv location
VENV := ".venv"

# ---- Helpers ----
default:
	@just --list

# ---- Setup Targets ----

# Setup Ansible/Molecule only (works on Mac/Linux)
setup-ansible:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Setting up Ansible and Molecule =="

	# Check for Python
	if ! command -v python3 >/dev/null 2>&1; then
		echo "Error: python3 not found. Please install Python 3.8+."
		exit 1
	fi

	# Create venv if it doesn't exist
	if [ ! -d "{{VENV}}" ]; then
		echo "Creating Python virtual environment..."
		python3 -m venv "{{VENV}}"
	fi

	# Install/upgrade packages
	echo "Installing Python packages..."
	"{{VENV}}/bin/pip" install -U pip wheel
	"{{VENV}}/bin/pip" install -U \
		ansible \
		ansible-lint \
		molecule \
		"molecule-plugins[docker]" \
		pytest

	# Verify installations
	echo ""
	echo "== Verifying installations =="
	"{{VENV}}/bin/ansible" --version
	"{{VENV}}/bin/molecule" --version

	# Check Docker
	if command -v docker >/dev/null 2>&1; then
		echo "Docker: $(docker --version)"

		# On Mac, check for Colima
		if [ "$(uname)" = "Darwin" ] && command -v colima >/dev/null 2>&1; then
			echo "Colima detected"
			if colima status >/dev/null 2>&1; then
				echo "✓ Colima is running"
			else
				echo "⚠ Colima is not running. Start it with: colima start"
			fi
		fi
	else
		echo ""
		echo "Note: Docker not found; molecule docker driver will fail until docker is installed."
		if [ "$(uname)" = "Darwin" ]; then
			echo "Install options for Mac:"
			echo "  1. Colima (lightweight): brew install colima && colima start"
			echo "  2. Docker Desktop: https://docs.docker.com/desktop/install/mac-install/"
		else
			echo "Run 'just setup' for full Linux setup (includes Docker)"
			echo "Or run 'just install-docker' to install Docker separately"
		fi
	fi

	echo ""
	echo "== Setup complete! =="
	echo "To activate: source {{VENV}}/bin/activate"
	echo "To run tests: just molecule-test"

# Full setup for Linux management machine
setup:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Full setup (Linux only) =="

	echo "== Installing base OS packages =="
	sudo apt-get update
	sudo apt-get install -y \
		ca-certificates curl gnupg lsb-release \
		git jq make \
		python3 python3-venv python3-pip pipx \
		dnsutils \
		knot-dnsutils \
		openssh-client

	echo "== Installing just (if missing) =="
	sudo apt-get install -y just || true

	echo "== Installing Terraform =="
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

	echo "== Installing Docker =="
	if ! command -v docker >/dev/null 2>&1; then
		sudo apt-get update
		if ! sudo apt-get install -y docker.io; then
			echo ""
			echo "ERROR: Failed to install docker.io"
			echo "This is often due to conflicts with standalone containerd."
			echo ""
			echo "To resolve:"
			echo "  1. Remove standalone containerd: sudo apt-get remove containerd"
			echo "  2. Install Docker: sudo apt-get install -y docker.io"
			echo ""
			echo "See docs/docker-setup-containerd.md for details"
			exit 1
		fi
		sudo systemctl enable docker
		sudo systemctl start docker
		sudo usermod -aG docker "$USER"
		echo "Added $USER to docker group"
	else
		echo "Docker CLI already installed"
		# Check if Docker daemon is accessible
		if ! docker ps >/dev/null 2>&1; then
			echo "Warning: Docker CLI found but daemon not accessible"
			echo "If using containerd, you may need to install docker.io or docker-ce"
			echo "Molecule requires the Docker API, not just containerd"
			echo "See docs/docker-setup-containerd.md for details"
		fi
	fi

	echo "== Setting up Ansible/Molecule =="
	just setup-ansible

	echo "== Verifying Terraform =="
	terraform version

	echo "== Verifying Docker =="
	docker --version

	echo ""
	echo "== Full setup complete! =="
	echo "Note: If Docker was just installed, you need to log out and back in"
	echo "      for docker group membership to take effect. Or run: newgrp docker"

# Optional helper if you want docker for Molecule on the management host
install-docker:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Installing Docker Engine (Ubuntu packages) =="

	# Check for containerd conflict
	if dpkg -l | grep -q "^ii.*containerd[^.]"; then
		echo ""
		echo "WARNING: Standalone containerd package detected"
		echo "This will conflict with docker.io installation"
		echo ""
		echo "Options:"
		echo "  1. Remove containerd and install docker.io (recommended)"
		echo "  2. Keep containerd and skip Docker (Molecule tests won't work)"
		echo ""
		echo "See docs/docker-setup-containerd.md for details"
		echo ""
		read -p "Remove containerd and install docker.io? (y/n) " -n 1 -r
		echo
		if [[ $REPLY =~ ^[Yy]$ ]]; then
			sudo apt-get remove -y containerd
		else
			echo "Skipping Docker installation"
			exit 0
		fi
	fi

	sudo apt-get update
	sudo apt-get install -y docker.io
	sudo systemctl enable docker
	sudo systemctl start docker
	sudo usermod -aG docker "$USER"
	echo ""
	echo "== Docker installed =="
	echo "Note: You need to log out and log back in for docker group membership to take effect."
	echo "Or run: newgrp docker"

# 3) molecule-test
molecule-test:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Molecule test for dns_authoritative =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	# Set roles path so Molecule can find them
	export ANSIBLE_ROLES_PATH="$(pwd)/{{ANSIBLE_DIR}}/roles"

	# Set up Docker environment for Colima (macOS)
	if [ "$(uname)" = "Darwin" ]; then
		if command -v colima >/dev/null 2>&1; then
			export DOCKER_HOST="unix://${HOME}/.colima/default/docker.sock"
		fi
	fi

	# Verify Docker is accessible
	if ! docker ps >/dev/null 2>&1; then
		echo "Error: Cannot connect to Docker!"
		if [ "$(uname)" = "Darwin" ]; then
			echo "If using Colima, ensure it's running: colima start"
			echo "If using Docker Desktop, ensure it's running"
		fi
		exit 1
	fi

	# Change to the test directory where molecule expects to find scenarios
	cd "{{ANSIBLE_DIR}}/tests"
	molecule test -s dns_authoritative

# ---- Terraform Commands ----

# Deploy all infrastructure
deploy-all: tf-init tf-apply ansible-dns ansible-web

# Deploy DNS infrastructure
deploy-dns: tf-init tf-apply ansible-dns

# Deploy web server infrastructure
deploy-web: tf-init tf-apply ansible-web

# Terraform commands
tf-init:
	#!/usr/bin/env bash
	set -euo pipefail
	echo "== terraform init =="
	cd terraform
	terraform init

tf-plan:
	#!/usr/bin/env bash
	set -euo pipefail
	if [ -f .proxmox-api.env ]; then
		source .proxmox-api.env
	fi
	echo "== terraform plan =="
	cd terraform
	terraform plan

tf-apply:
	#!/usr/bin/env bash
	set -euo pipefail
	if [ -f .proxmox-api.env ]; then
		source .proxmox-api.env
	fi
	echo "== terraform apply =="
	cd terraform
	terraform apply -auto-approve

tf-destroy:
	#!/usr/bin/env bash
	set -euo pipefail
	echo "== terraform destroy =="
	cd terraform
	terraform destroy

# Validation commands
tf-validate:
	#!/usr/bin/env bash
	set -euo pipefail
	echo "== terraform validate =="
	cd terraform
	terraform validate

tf-lint:
	#!/usr/bin/env bash
	set -euo pipefail
	echo "== terraform lint =="
	cd terraform
	tflint --init || true
	tflint || true

ansible-dns:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== ansible playbook: dns.yml =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook -i "{{INV}}" dns.yml

build-caddy:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Building custom Caddy binary =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook local-setup.yml

ansible-web: build-caddy
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== ansible playbook: web-server.yml =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook -i "{{INV}}" web-server.yml

ansible-local:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== ansible playbook: local-setup.yml =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook local-setup.yml

validate-dns:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Validate DNS and ACME configuration =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook validate-dns.yml

deploy-static:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Deploy static web assets =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook deploy-static.yml

# Manage secrets in vault
manage-secrets:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Ansible Vault Secrets Manager =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	python3 scripts/manage-secrets.py

# Deploy Authentik identity management
deploy-authentik: tf-init tf-apply ansible-authentik

ansible-authentik:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== ansible playbook: authentik.yml =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook -i "{{INV}}" authentik.yml

# Deploy mail server with Postfix, Dovecot, OpenDKIM
deploy-mail: tf-init tf-apply ansible-mail

ansible-mail:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== ansible playbook: mail.yml =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook -i "{{INV}}" mail.yml

# Validate mail server configuration and DNS records
validate-mail:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Validate mail server configuration =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook validate-mail.yml

# Mailjet Domain Verification (Infrastructure as Code)
# =====================================================

# Step 1: Retrieve DNS records from Mailjet API
mailjet-setup:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Retrieving Mailjet DNS records =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook mailjet-setup.yml

# Step 2: Apply DNS records automatically
mailjet-apply:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Applying Mailjet DNS records =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook mailjet-apply-dns.yml

# Step 3: Check verification status
mailjet-check:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Checking Mailjet verification =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-playbook mailjet-check.yml

# Complete Mailjet setup workflow (all steps)
mailjet-complete:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Running complete Mailjet setup =="
	echo ""
	echo "Step 1: Retrieving DNS records..."
	just mailjet-setup
	echo ""
	echo "Step 2: Applying DNS records..."
	just mailjet-apply
	echo ""
	echo "Step 3: Waiting for DNS propagation (30 seconds)..."
	sleep 30
	echo ""
	echo "Step 4: Checking verification status..."
	just mailjet-check || echo "\nIf verification failed, wait a few more minutes and run: just mailjet-check"

# Mail Server Management
# ======================

# Check mail server logs
mail-logs:
	#!/usr/bin/env bash
	set -euo pipefail

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible mail -i "{{INV}}" -m shell -a "journalctl -t postfix/smtp -t postfix/qmgr -n 50 --no-pager"

# Check mail queue
mail-queue:
	#!/usr/bin/env bash
	set -euo pipefail

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible mail -i "{{INV}}" -m shell -a "postqueue -p"

# Flush/retry mail queue
mail-flush:
	#!/usr/bin/env bash
	set -euo pipefail

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible mail -i "{{INV}}" -m shell -a "postqueue -f"

ansible-lint:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== ansible-lint =="

	# Activate venv
	source "{{ANSIBLE_DIR}}/scripts/activate-venv.sh" "{{VENV}}"

	cd "{{ANSIBLE_DIR}}"
	ansible-lint

# Update dynamic DNS with current public IP
ddns-update:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== Dynamic DNS Update =="
	"{{ANSIBLE_DIR}}/scripts/ddns_update.sh"
	echo ""
	echo "Tip: Customize with environment variables:"
	echo "  OWNER=home.example.net. just ddns-update      # Update different subdomain"
	echo "  UPDATE_APEX=false just ddns-update              # Don't update apex record"

# Integration test: uses terraform outputs + script
integration-test:
	#!/usr/bin/env bash
	set -euo pipefail

	echo "== integration test =="
	int_ip="$(cd terraform && terraform output -raw dns_int_ip)"
	web_ip="$(cd terraform && terraform output -raw www_ip)"
	echo "dns-int: $int_ip"
	echo "web_server: $web_ip"
	bash "{{ANSIBLE_DIR}}/tests/integration/dns_verify.sh" "192.0.2.20" "$int_ip"

# Convenience: run the whole pipeline
# Note: molecule-test requires Linux or working Docker setup
# Use integration-test for end-to-end validation on deployed infrastructure
check: tf-validate tf-lint ansible-lint

# Full check including integration tests (requires deployed infrastructure)
check-all: check integration-test
