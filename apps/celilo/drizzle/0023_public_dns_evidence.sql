-- `public_dns_evidence` — consecutive runs the public-reachability check could
-- obtain no evidence about a subject.
--
-- A probe that could not run is not a pass. celilo-website's external check
-- already got this half right and half wrong: it records an unreachable prober
-- as *undetermined* rather than a failure (correct — a prober blip once paged
-- three modules at once) but then emits no check item at all, so a real outage
-- produced complete silence for nine days.
--
-- Counting the absences closes that without reintroducing the noise: one
-- undetermined run is still silent, N consecutive ones are their own finding,
-- distinguishable from "the site is unreachable". A subject that answers has
-- its row dropped, which is what makes the count consecutive.

CREATE TABLE `public_dns_evidence` (
	`subject` text PRIMARY KEY NOT NULL,
	`undetermined_runs` integer DEFAULT 0 NOT NULL,
	`last_checked_at` integer DEFAULT (unixepoch()) NOT NULL
);
