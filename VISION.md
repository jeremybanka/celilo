# Updated vision

This is an application deployment tool for opinionated networks. It recognizes six different network zones:

- internal (secured from the internet. a place where clients are placed. prefer not to host services here.)
- external (public internet. subject to the high-seas of internet mischief)
- management (most secure network for clients that need privileged access)
- dmz (network for internet-available services that can be accessed without a VPN)
- app (network for more sensitive services that can only be accessed by the dmz and by the management networks)
- secure (network for the most sensitive services that can only be accessed by the app network and the management network)

Not all of these network zones are necessarily available in a given installation. When a person first starts on this project, they probably only have `internal` available. That is okay. When they install a firewall, that can provide them with `dmz`, `app`, `secure`, and `management`. When they install the vps, that can provide them with `external`. This project requires machines to be installable on these various networks, if those networks exist. The `proxmox` capability turns on the ability for machines to be installable on the `dmz`, `app`, `secure`, and `internal` networks (assuming there is a firewall; if there is no firewall, machines can only be deployed to `internal`). A `vps` service allows machines to be deployed to `external`.

This is a software system that flexes and grows with a user's current network. If the user only has a single linux system and no firewall, they can hand conductor the IP address and ssh key for the system they have, and they can deploy the `public-web` netapp. This netapp *prefers* to be installed in the `dmz` network, but is "willing" to be installed on the `internal` network instead. If the user deploys their `public-web` to `internal`, the system will provide the option of upgrading the `public-web` system into the `dmz`.

There is value in having the `public-web` plugin be installed without `public-dns`. But if this is the case, the `public-web` system will not be able to get a real TLS certificate and will not be accessible from the internet.

We also need the capability of having a `border-gateway` which connects `internal` and `external` routers. This can be the same as the `firewall` system or it can be separate. If you add a `border-gateway` plugin to your system, you're saying "I can port-forward from the internet to the internal network and I can reach the external network". This plugin allows for *manual configuration* or *automated configuration* of the border-gateway system.

The `public-web` plugin doesn't reach its full maturity until it has both `firewall` and `border-gateway` plugins installed into the network, but it *will* function without either one!

Actions:
1. rename `dns-external` to `vps`
2. create a `firewall` capability which provides the ability to add network zones
3. create a `border-gateway` capability which is needed for 










