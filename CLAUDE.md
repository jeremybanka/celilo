This is a project for managing a home lab using terraform and ansible.

1. basic information about the home lab is stored in HOME_LAB_GUIDE.md Any information you need to know about the lab should be in there.
2. all management is done from a specific server called `beso`. All terraform and ansible commands are launched from there. They are not launched from this machine. Please do not attempt to run terraform or ansible from this machine.
3. this project has a justfile that acts as a central switchboard. All operations should be runnable as a just command.
4. all secrets are managed by running `just manage-secrets`, which in turn edits an ansible vault. If there is a new secret to manage, the manage-secrets script must be updated.