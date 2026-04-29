
 cd /celilo/modules

  # System init
  c system init --accept-defaults \
      network.dmz.subnet=10.0.10.0/24 \
      network.app.subnet=10.0.20.0/24 \
      network.secure.subnet=10.0.30.0/24 \
      network.internal.subnet=192.168.0.0/24 \
      primary_domain=iamtheinternet.org \
      admin.email=admin@iamtheinternet.org \
      dns.primary=100.100.0.1 \
      dns.fallback=1.0.0.1,8.8.8.8

  # Import all modules
  c module import namecheap
  c module import greenwave
  c module import iptables
  c module import caddy
  c module import authentik

  c machine add 192.168.0.254 --ssh-user root --earmark iptables
  # c service add proxmox 
  c machine add 10.0.10.10 --ssh-user root
  c machine add 10.0.20.10 --ssh-user root --earmark lunacycle
  c machine add 10.0.20.20 --ssh-user root --earmark authentik

  # Pre-configure secrets and non-derivable config
  c module config set namecheap domains '["iamtheinternet.org"]'
  c module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'
  c module config set greenwave router_ip 192.168.0.1
  c module secret set greenwave router_username admin
  c module secret set greenwave router_password admin
  c module config set iptables nat_ip 192.168.0.253
  c module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir

  # Deploy (iptables without --no-interactive so $machine: derivation runs)
  c module deploy namecheap
  c module deploy greenwave
  c module deploy iptables
  c module deploy caddy
  c module deploy authentik

  c module import /celilo/e2e/packages/example.netapp --skip-verify

ssh fw-ext
