{
  description = "Caddy build environment with Go toolchain";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      # Support multiple systems
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in
    {
      devShells = forAllSystems (system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          default = pkgs.mkShell {
            buildInputs = with pkgs; [
              go_1_23
              git
              curl
            ];

            shellHook = ''
              echo "Caddy build environment ready"
              echo "Go version: $(go version)"
              export GOPATH=$HOME/go
              export PATH=$GOPATH/bin:$PATH
            '';
          };
        });
    };
}
