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
        pythonEnv = pkgs.python311.withPackages (ps: with ps; [
          # Core infrastructure tools
          ansible
          ansible-lint
          pydantic
          pyyaml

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

            # Task runner (alternative to just if needed)
            just

            # Optional: Docker for molecule tests
            # Uncomment if you want Docker in the nix environment
            # docker
            # docker-compose
          ];

          shellHook = ''
            echo "🚀 Infrastructure Management Environment"
            echo ""
            echo "Available tools:"
            echo "  • Python ${pythonEnv.pythonVersion} with ansible, textual, httpx"
            echo "  • Terraform $(terraform version -json | jq -r .terraform_version)"
            echo "  • Ansible $(ansible --version | head -n1 | cut -d' ' -f3 | tr -d ']')"
            echo "  • just (task runner)"
            echo "  • wireguard-tools (wg, wg-quick)"
            echo "  • doctl (DigitalOcean CLI)"
            echo ""
            echo "Quick start:"
            echo "  just --list              # Show available commands"
            echo "  just mail-manager        # Launch Mail Manager TUI"
            echo "  just deploy-dns          # Deploy DNS infrastructure"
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
