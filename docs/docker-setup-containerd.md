# Docker Setup with Existing containerd

If you have `containerd` already installed and get conflicts when trying to install Docker, here are your options:

## Option 1: Install Docker.io (Recommended for simplicity)

Remove the conflicting containerd and install Docker from Ubuntu repos:

```bash
# Remove standalone containerd
sudo apt-get remove containerd

# Install docker.io (includes its own containerd)
sudo apt-get install -y docker.io
sudo systemctl enable docker
sudo systemctl start docker
sudo usermod -aG docker "$USER"

# Activate docker group (or log out/in)
newgrp docker

# Test
docker ps
```

## Option 2: Use Docker with existing containerd (Advanced)

If you need to keep the existing containerd setup, you can install just the Docker CLI and configure it to use containerd:

```bash
# Install docker CLI only
sudo apt-get install -y docker.io-cli

# Configure Docker to use containerd socket
sudo mkdir -p /etc/docker
echo '{"hosts": ["unix:///run/containerd/containerd.sock"]}' | sudo tee /etc/docker/daemon.json

# Note: This may not work perfectly with Molecule, which expects full Docker API
```

## Option 3: Skip Docker and Molecule tests

Molecule tests are optional for development. You can:
- Skip running `just molecule-test`
- Use `just integration-test` instead (tests against deployed infrastructure)
- All other functionality (Terraform, Ansible, ddns-update) works without Docker

## Check what you have installed

```bash
# Check for containerd
dpkg -l | grep containerd

# Check for docker
dpkg -l | grep docker

# Check if Docker daemon is running
systemctl status docker || echo "Docker service not found"
systemctl status containerd || echo "Containerd service not found"
```

## Recommendation

For the simplest setup on beso (management machine), use **Option 1**: remove standalone containerd and install docker.io. This gives you full Docker functionality for Molecule tests.
