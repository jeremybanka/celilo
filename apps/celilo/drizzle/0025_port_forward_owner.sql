-- Ownership of a firewall registration is a SET, not a label
-- (openspec/changes/consumer-removal-cleanup, D5a).
--
-- `port_forwards` had no owner column at all, so nothing could tell which
-- consumer a DNAT rule was minted for — the reason removing a module left the
-- rule on the box with nothing in the registry to explain it.
--
-- Adding the column alone would introduce a WORSE bug than it fixes. Both
-- unique indexes keyed the row WITHOUT an owner, and both stores
-- delete-then-insert on that tuple, so consumer B registering what consumer A
-- already has silently replaces A's row. Put an owner beside such an index and
-- removing B deletes a rule A still needs. So the owner joins the index: two
-- owners of one forward are two rows, and the row dies exactly when the last
-- module that wants it goes away. `renderRuleset` dedupes on the rule tuple so
-- the pair still emits one DNAT rule.
--
-- NOT destructive, though Phase 0 would permit it. Existing rows keep serving
-- with `registered_by = ''` (unattributed): dropping them would empty the
-- desired-state registry while the boxes keep their applied rules, and the
-- first firewall converge after the upgrade would then render a ruleset missing
-- every forward except the one the deploying module just re-registered. The
-- unattributed rows are adopted the next time their owner re-declares the same
-- target (see `buildPortForwardStore.replace`).

ALTER TABLE `port_forwards` ADD `registered_by` text DEFAULT '' NOT NULL;--> statement-breakpoint
DROP INDEX `port_forwards_unique_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `port_forwards_unique_idx` ON `port_forwards` (`firewall_ip`,`internal_ip`,`port`,`protocol`,`ingress_ip`,`registered_by`);--> statement-breakpoint
DROP INDEX `trusted_sources_unique_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `trusted_sources_unique_idx` ON `trusted_sources` (`firewall_ip`,`subnet`,`registered_by`);
