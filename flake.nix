{
  description = "Infrastructure management environment with Ansible, Terraform, and Python tools";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = import nixpkgs {
          inherit system;
          config.allowUnfree = true; # For terraform
        };

        # Python environment with all dependencies
        pythonEnv = pkgs.python313.withPackages (ps: with ps; [
          # Core infrastructure tools
          ansible
          pydantic
          pyyaml

          # Cryptography (required for ansible-vault)
          cryptography

          # Mail Manager TUI dependencies
          textual
          httpx

          # Testing dependencies
          pytest
          molecule

          # Additional useful packages
          jinja2
          requests
        ]);

      in
      {
        devShells.default = pkgs.mkShell {
          buildInputs = with pkgs; [
            # Python environment with all packages
            pythonEnv

            # Ansible tooling
            ansible-lint

            # Infrastructure as Code
            terraform

            # Network and DNS tools
            dig
            knot-dns  # includes kdig, knsupdate
            openssh
            netcat
            curl
            jq

            # Wireguard tools (for VPN management)
            wireguard-tools

            # DigitalOcean CLI (optional but useful)
            doctl

            # Version control
            git

            # Task runner
            just

            # Docker for molecule tests
            # Note: On Linux, you may need to start the Docker daemon separately
            # On macOS, Docker Desktop or Colima provides the daemon
            docker
            docker-compose
          ];

          shellHook = ''
            echo "🚀 Infrastructure Management Environment (Pure Nix)"
            echo ""
            echo "Available tools:"
            echo "  • Python ${pythonEnv.pythonVersion} with ansible, molecule, textual, httpx"
            echo "  • Terraform $(terraform version -json | jq -r .terraform_version)"
            echo "  • Ansible $(ansible --version | head -n1 | cut -d' ' -f3 | tr -d ']')"
            echo "  • ansible-lint (for playbook linting)"
            echo "  • molecule (for role testing)"
            echo "  • docker & docker-compose"
            echo "  • just (task runner)"
            echo "  • wireguard-tools (wg, wg-quick)"
            echo "  • doctl (DigitalOcean CLI)"
            echo ""
            echo "Quick start:"
            echo "  just --list              # Show available commands"
            echo "  just mail-manager        # Launch Mail Manager TUI"
            echo "  just deploy-dns          # Deploy DNS infrastructure"
            echo "  just ansible-lint        # Lint playbooks"
            echo "  just molecule-test       # Test roles (requires Docker daemon)"
            echo ""
            echo "✨ Everything provided by Nix - fully reproducible!"
            echo ""

            # Check Docker daemon availability
            if ! docker info >/dev/null 2>&1; then
              echo "⚠️  Docker daemon not running or not accessible"
              echo "   For molecule tests, ensure Docker is running:"
              echo "   - Linux: sudo systemctl start docker"
              echo "   - macOS: Start Docker Desktop or 'colima start'"
              echo ""
            fi

            echo "Environment active. Type 'exit' to leave."

            # Set vault password file path for convenience
            export VAULT_PASSWORD_FILE="$PWD/.vault_pass"

            # Add current directory to PYTHONPATH for local imports
            export PYTHONPATH="$PWD/ansible:$PYTHONPATH"

            # Ensure SSH agent is available
            if [ -z "$SSH_AUTH_SOCK" ]; then
              echo ""
              echo "⚠️  SSH agent not detected. You may need to run:"
              echo "    eval \$(ssh-agent) && ssh-add"
            fi
          '';

          # Environment variables
          ANSIBLE_ROLES_PATH = "./ansible/roles";
          TF_IN_AUTOMATION = "1";
        };
      }
    );
}
