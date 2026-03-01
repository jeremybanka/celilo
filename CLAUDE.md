This is a project for managing a home lab using terraform and ansible.

1. basic information about the home lab is stored in HOME_LAB_GUIDE.md Any information you need to know about the lab should be in there.
2. this project has a justfile that acts as a central switchboard. All operations should be runnable as a just command.
3. all secrets are managed by running `just manage-secrets`, which in turn edits an ansible vault. If there is a new secret to manage, the manage-secrets script must be updated.
4. There is a VPS server ("dns-ext") that handles outside DNS and tunnels some traffic into the network from outside.

