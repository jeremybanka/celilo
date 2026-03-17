# Introduction
I want to introduce a few new concepts into this project: services, hardware, and policies.

## Hardware or maybe "machines" or maybe "hosts" or maybe "metal"

The idea here is that you need to be able to identify to the system that you have a machine that is able to be used for hosting a netapp. Basically, you can have a pool of machines that can be used for deployments. These machines have static IP addresses and pre-shared SSH keys and live in a specific zone. So essentially, when a person starts off with this project, they may set up ubuntu on a raspberry pi, for example, and then add that in to a pool on a specific zone. Then, if someone then wants to install homebridge or something on it, then they can.

Alternatively, a person could set up a machine as a VPS and add that to an "external" zone. At that point, depending on your *policy*, you could deploy a web server to that zone directly.

When a person starts out, they have only an `internal` network and an unmanaged border-gateway. They have no ability to deploy anything. They have to either add a machine or a service to get started. Therefore, the initial configuration of the system requires configuring only the border-gateway router: ip address. The only purpose of this is to understand when given an IP address of hardware that has been added: knowing what zone that hardware is in.

## Container Services

A container service can be either an external service such as DigitalOcean or an internal service such as Proxmox. Services have API keys. These services are responsible for creating new containers and can be used when installing new netapps. A person can have a container service instead of a machine. It would also be a nice feature to migrate a machine between a service and metal. It would also be cool to be able to migrate a container from one service to another (e.g. from digital ocean to proxmox or vice-versa).

## Other services

we should also have the notion of capturing other services such as mailjet.

## Policies

A person has an active "network policy" which provides opinions about how netapps should be provisioned. The initial policy is "internal-low-security" or some such but could be transitioned to "external-low-security" if an external container service is added. 
When a security-policy is in play, it specifies where containers are deployed to and will prevent users from deploying apps to zones which are not allowed. Some policies require certain infrastructure to be in place before they can be adopted. For example, `internal-high-security` requires a firewall (and perhaps a switch). If you are running the `internal-high-security` policy, then web servers can only be deployed to the `dmz`, `idp` can only be deployed to `app`, etc. 