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

            # Optional: Docker for molecule tests
            # Uncomment if you want Docker in the nix environment
            # docker
            # docker-compose
          ];

          shellHook = ''
            echo "🚀 Infrastructure Management Environment (Pure Nix)"
            echo ""
            echo "Available tools:"
            echo "  • Python ${pythonEnv.pythonVersion} with ansible, textual, httpx, cryptography"
            echo "  • Terraform $(terraform version -json | jq -r .terraform_version)"
            echo "  • Ansible $(ansible --version | head -n1 | cut -d' ' -f3 | tr -d ']')"
            echo "  • ansible-lint (for playbook linting)"
            echo "  • just (task runner)"
            echo "  • wireguard-tools (wg, wg-quick)"
            echo "  • doctl (DigitalOcean CLI)"
            echo ""
            echo "Quick start:"
            echo "  just --list              # Show available commands"
            echo "  just mail-manager        # Launch Mail Manager TUI"
            echo "  just deploy-dns          # Deploy DNS infrastructure"
            echo "  just ansible-lint        # Lint playbooks"
            echo ""
            echo "✨ Everything provided by Nix - fully reproducible!"
            echo ""
            echo "Environment active. Type 'exit' to leave."

            # Set vault password file path for convenience
            export VAULT_PASSWORD_FILE="$PWD/.vault_pass"

            # Add current directory to PYTHONPATH for local imports
            export PYTHONPATH="$PWD/ansible:$PYTHONPATH"

            # Ensure SSH agent is available
            if [ -z "$SSH_AUTH_SOCK" ]; then
              echo ""
              echo "⚠️  Note: SSH agent not detected. You may need to run:"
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
