-- Module pause/unpause (openspec/changes/module-pause-lifecycle).
--
-- Purely additive: `state` gains a new legal value 'PAUSED' (no constraint to
-- alter — the column is free text typed only in TypeScript), plus two nullable
-- columns. Every existing module is simply not paused, so there is nothing to
-- backfill.
--
-- `paused_at` is not decoration. A pause suppresses the alerting that would
-- otherwise report the module as down, so the paused-ness itself has to be
-- loud; the DURATION is what distinguishes a maintenance window from an outage
-- someone forgot about, and `state` alone cannot answer it (design D7).
--
-- Note for rollback: an older CLI reading state='PAUSED' hits a value outside
-- its union and fails to recognise it, rather than reading the module as live.
-- Loud beats silent — but it still has no `unpause`, so unpause everything
-- before downgrading.

ALTER TABLE `modules` ADD `paused_at` integer;--> statement-breakpoint
ALTER TABLE `modules` ADD `pause_reason` text;--> statement-breakpoint
CREATE INDEX `modules_state_idx` ON `modules` (`state`);
