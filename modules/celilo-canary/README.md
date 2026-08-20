# Celilo Canary

This is a deliberately small production-path proof. Celilo allocates and
provisions a DMZ LXC, installs nginx, checks it with the standard remote probe,
and registers `/canary` with `private_web`. The public internet receives no DNS
record and no firewall exposure for this module.
