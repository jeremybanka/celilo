# backup-staging-leak

Backups are killed by a 60s handler timeout, stranding multi-GB staging dirs in /tmp forever; add a durable reaper and a disk_space monitor
