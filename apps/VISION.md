# Architecture and vision for Celilo

Celilo is an opinionated deployment system for applications and network infrastructure. If a network is "Celilo-compatible", celilo can be used to automate the deployment and configuration of applications in a highly streamlined and close to zero-config manner.

Celilo achieves this through a few core concepts:

1. Zones. Zones are networks that provide specific security and routing guarantees. Celilo recognizes a certain number of zones that applications can be deployed onto. If a network supports these zones, then it is compatible with celilo. The current set of zones that celilo recognizes is: `internal`, `dmz`, `app`, `secure`, `secure-mgmt`, and `external`. (`secure-mgmt` is celilo's own control plane, outside the data-plane tier chain.)
2. Modules. Modules are self-contained tarballs that provide all the application binaries, terraform setup, ansible scripts, and celilo hooks to make an application function in a celilo-compatible network. If a module needs network services as part of its configuration work, it has the ability to make calls to specific `capabilities`. Modules are developed either as "core" (or "batteries included") celilo modules which provide a large and highly useful baseline of services for users, or by third-party developers who want to automate their own infrastructure or deploy their own applications using Celilo as a deployment platform. All modules have a `manifest.yml` file which declares how the module will be deployed and what capabilities it relies on. More information about modules and how they work is specified in the `reference/MODULE_DEVELOPMENT_GUIDE.md` file.
3. Capabilities. Capabilities are interfaces for network services. For example: firewalls, name-services, identity-providers, web servers. Many applications need to make use of additional network services when they set up (e.g. a web app needs to configure the web server). Capabilities are themselves modules that also promise to comply with a standardized interface that is specified by the celilo system. Modules that can benefit from services of a capability need to declare a dependence on that capability (e.g. a web app that would like to leverage the fact that the network already has a fully-provisioned caddy server would declare a dependency on the `public_web` capability). And, in order to install a module that has a dependency on a public capability, another module which implements that capability must have already been installed (e.g. `caddy` is a module that implements the public_web capability, and must have been installed first).
4. Hooks. Modules can provide standard hooks if they want to provide additional services or if they need to be able to run some code configuring themselves independent of ansible. This can include things like calling into capabilities for setup (like allocating a route in the web server or allocating a name with the dns registrar or allocation an OIDC client-id with the Identity Provider).
5. Container services and machines. Celilo has the notion that applications need to be able to deploy code to servers that live in specific zones. Celilo manages this infrastructure by allowing users to designate real hardware that can be used as a pool or to be earmarked specifically for one or more modules. Celilo also keeps track of resources like VMIDs and IP addresses so that the user does not have to.

## Ground principles of Celilo:

1. Modules are independent of the system. Celilo does not have module-specific code and never will. Celilo interacts with modules only through canonical hooks and the `manifest.yml` file — no special-casing of specific modules anywhere in the codebase, including e2e tests. Celilo code works with capabilities, not with named modules.
2. Modules take care of themselves. Modules own their own build and caching process. It's up to them to deploy code as efficiently and securely as possible.
3. Modules have their own lifecycle independent of celilo. Modules must be discovered, downloaded, installed, configured, and deployed. They can also be backed up (if they offer this function), updated, and removed once installed. Celilo will not allow a module to be removed if it provides a capability that other installed-modules rely on.
4. We believe networks are more-or-less the same. The more they follow standard conventions, the easier they are to reason about. We take no shortcuts on operational integrity; setting up applications completely correctly the first time leads to the simplest outcome for network configuration. Taking shortcuts in security or operational efficiency leads to more complicated networks that are harder to reason about and therefore harder to automate.
5. Automated secrets management. Secrets are often required for network infrastructure components to communicate securely. Secrets management is one of the more complex pieces of deployment automation. By centralizing this into Celilo, the system can take complete responsibility for most secrets: modules declare the secrets they need and specify their format, whether a given secret should be user-provided or system-generated (e.g. random TSIG keys, self-signed certificates, API tokens). Celilo generates system-managed secrets automatically and delivers all secrets to the modules that need them — the user never has to manually wire secrets between services.
6. Aggressive automation. *Everything* should be automated. Use whatever tools are necessary to make this happen, including terraform and ansible. Everything else is on the table as well: playwright, typescript hooks, whatever you need. A user should not have to take manual steps to set systems up. Everything should be idempotent. All configuration should be absolutely simple and straightforward from a user perspective.
7. Testability. Deployments should be testable. You should not have to find out if things don't work in production. This leads us to our section on e2e testing below.
8. Absolute maximum security. No compromises are made in security, ever. When everything is automated, there is never a reason to skip steps or accept "good enough" security. In a world where AI systems can both augment attackers and augment deployment best-practices, we can never allow ourselves the luxury of half-measures with security.

## Ground principles of e2e testing

We simulate realistic networks so that developers can test their application deployment with confidence. ISP routers and resolvers behave realistically; we can enumerate these behaviors precisely if needed.

The `cele2e` executable is available both for testing Celilo's own core modules and as a tool for third-party module developers integrating with Celilo as a deployment platform. Our goal: if your e2e tests pass, you deploy to production with no issues.

## Batteries included baseline modules

The vision for the baseline celilo project is to provide all the modules that a person might need to deploy a modern app.

### Available now

1. Proper name resolution (Technitium, Knot/Unbound)
2. HTTPS termination of web traffic (Caddy)
3. Proper firewall isolation of all sensitive systems, respecting their various levels of sensitivity (iptables, Greenwave)
4. Proper identity-management integration so that developers do not have to reinvent solutions to solved problems (Authentik)

### Planned

5. Proper log management
6. Proper monitoring infrastructure
7. Proper backup and restore infrastructure
8. Implementation of security services such as SIEM and XDR
9. Implementation of WAF systems to protect infrastructure
10. Implementation of High Availability and service migration to keep services online in the event of an outage

### Planned platform features

- Online module library: a searchable registry where users can find modules suited to their needs
- Permission system: lab managers can review and opt-in to the specific changes a module requests before installation
- Module signing: cryptographic chain-of-custody verification for all modules

## Security policies

Our stance on security can be somewhat flexible, however, depending on the resources that the owner/operator/administrator/user of the celilo system has at their disposal. Sometimes they do not have an infinite array of hardware systems to provide full separation between web server and application server and database, for example. Celilo will therefore have the notion of "security policies" which are configurable by the operator. We will talk about these at a high level:

### Currently implemented

1. Maximum security: The default policy. It requires that

   1. machines in the `external` zone can only initiate connections to specific machines and ports in the `dmz` zone (and, of course, the `external` zone, as there's nothing we can do to prevent that)
   2. machines in the `dmz` zone can initiate access to specific machines and ports in the `app` zone.
   3. machines in the `app` zone can initiate connections to specific machines and ports in the `secure` zone.
   4. machines in the `secure` zone cannot initiate connections anywhere, except during maintenance windows.
   5. machines on the `internal` zone can *only* initiate connections to specific machines and ports in the `dmz` zone and to any machines and ports in the `external` zone.

### Planned

2. Minimum security: addresses the reality of a hardware-constrained network. Perhaps there are not sufficient machines available to separate your web server from your application server from your database. Perhaps you don't even have a proper external firewall. In this situation, we want to allow operators to use the system with the equipment that they do have in order to potentially grow into a better environment in the future. This version:

   1. There are only two zones in play: `internal` and `external`
   2. Machines on the `external` zone can reach specific machines on specific ports on the `internal` zone.
   3. Machines on the `internal` zone can reach any machine on the `external` zone (same as maximum security case).
   4. Modules will specify the zones that they want machines to deploy to for each security-profile case.

3. External security: targeted for the use-case where operators want to deploy systems on externally-managed cloud infrastructure. This configuration does not attempt to provide for self-hosting, or could be an emergency-response to a problem in the operator's self-hosted infrastructure.

   1. There is no `internal` zone.
   2. There is *only* an `external` zone. There is no concept of a separate firewall entity that manages filters and address-translation.
   3. Computers (either VPSes or real external hardware) have to manage their own security. This is intentionally left under-specified for now.
