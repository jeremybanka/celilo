-- `dns_registrations.companion` — the name celilo claimed on a module's
-- behalf rather than one a module asked for.
--
-- `www.<domain>` and `<domain>` are one name pair: declaring either claims the
-- other. The declared name fails the deploy if it cannot be published; the
-- companion is best effort, because failing a deploy over a name nobody
-- requested is punitive. Best effort must not mean silent, though — a working
-- www beside a dead apex is celilo#626 in miniature — so companion rows are
-- watched by the `public_dns` check like any other, and carry the manual
-- registrar remediation when they diverge.
--
-- Existing rows are all declared names: nothing claimed a companion before
-- this migration.

ALTER TABLE `dns_registrations` ADD COLUMN `companion` integer DEFAULT false NOT NULL;
