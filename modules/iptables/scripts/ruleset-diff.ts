/**
 * What a converge would REMOVE, and whether it can explain the removal
 * (openspec/changes/firewall-converge-safety, D2/D6).
 *
 * The converge replaces the entire table, so an omission by the renderer is
 * indistinguishable from a deliberate deletion at apply time. The diff is what
 * makes them distinguishable — and it is exact set algebra rather than a
 * heuristic, because `applyRenderedConfig` retains the file it replaced as
 * `<path>.celilo-prev`, giving a durable record of what celilo LAST rendered:
 *
 *   removals       = persisted \ rendered_new
 *   attributable   = removals ∩ rendered_prev   (celilo authored it, no longer does)
 *   unattributable = removals \ rendered_prev   (present, but never ours)
 *
 * The diff basis is the PERSISTED `rules.v4`, not the live kernel table. The
 * trade-off, stated rather than papered over: this cannot protect a rule that
 * exists only in the live table. That is exactly what happened in the incident
 * — a hand-added MASQUERADE vanished when a reload reverted rules.v4. Accepted
 * deliberately: an unpersisted rule is already lost at the next reboot, and
 * celilo should not claim to guard state it never wrote. Live-vs-persisted
 * drift is still REPORTED (see `driftAgainstLive`), but never feeds the
 * block/apply decision.
 */

/** A rule normalised for comparison: `<table> <rule spec>`, e.g. `nat -A POSTROUTING …`. */
export type RuleSpec = string;

/**
 * Normalise one rule line so a rule written by `iptables-save` compares equal to
 * the same rule rendered by celilo: drop packet/byte counters, collapse
 * whitespace, sort the comma lists in `--state`/`--ctstate` (the kernel
 * reports `RELATED,ESTABLISHED` where the renderer writes the other order),
 * and erase two harmless `iptables-save` canonicalisations:
 *
 * - an IPv4 host selector is emitted with its implicit `/32` suffix;
 * - `-p tcp|udp` is emitted with the corresponding, redundant match module.
 */
function normaliseRule(line: string): string {
  return line
    .replace(/\[\d+:\d+\]/g, '')
    .replace(
      /(--c?state)\s+(\S+)/g,
      (_, flag, list) => `${flag} ${list.split(',').sort().join(',')}`,
    )
    .replace(
      /(^|\s)(-s|--source|-d|--destination)\s+((?:\d{1,3}\.){3}\d{1,3})(?:\/32)?(?=\s|$)/g,
      (_, prefix, flag, address) => `${prefix}${flag} ${address}`,
    )
    .replace(
      /(^|\s)(-p|--protocol)\s+(tcp|udp)\s+-m\s+\3(?=\s|$)/g,
      (_, prefix, flag, protocol) => `${prefix}${flag} ${protocol}`,
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse an `iptables-restore` / `iptables-save` file into normalised, table-
 * qualified rule specs. Comments, chain declarations and COMMIT carry no
 * policy that a removal diff is about, so they are dropped.
 */
export function parseRuleset(text: string): RuleSpec[] {
  const specs: RuleSpec[] = [];
  let table = 'filter';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(':') || line === 'COMMIT') continue;
    if (line.startsWith('*')) {
      table = line.slice(1).trim();
      continue;
    }
    specs.push(`${table} ${normaliseRule(line)}`);
  }
  return specs;
}

export interface RulesetDiff {
  /** Rules present in the persisted set that the rendered set omits. */
  removals: RuleSpec[];
  /** Removals celilo itself last rendered — the registry change explains them. */
  attributable: RuleSpec[];
  /** Removals celilo never rendered — present on the box, but never ours. */
  unattributable: RuleSpec[];
  /**
   * True when there is no retained previous render to attribute against (the
   * first converge after this change lands). Every removal would otherwise read
   * as unattributable; the caller adopts the current set as the baseline
   * instead of demanding an override on first run.
   */
  bootstrap: boolean;
}

export interface RulesetDiffInput {
  /** The ruleset about to be applied. */
  rendered: string;
  /** The persisted `rules.v4` currently on the box. */
  persisted: string;
  /** The retained previous render (`rules.v4.celilo-prev`), or null if absent. */
  previous: string | null;
}

export function diffRuleset(input: RulesetDiffInput): RulesetDiff {
  const renderedSet = new Set(parseRuleset(input.rendered));
  const removals = [...new Set(parseRuleset(input.persisted))].filter(
    (rule) => !renderedSet.has(rule),
  );

  if (input.previous === null) {
    return { removals, attributable: [], unattributable: [], bootstrap: true };
  }

  const previousSet = new Set(parseRuleset(input.previous));
  return {
    removals,
    attributable: removals.filter((rule) => previousSet.has(rule)),
    unattributable: removals.filter((rule) => !previousSet.has(rule)),
    bootstrap: false,
  };
}

/**
 * Rules the live kernel table holds that the persisted file does not, and vice
 * versa. Reported as a warning only (D6): the refusal logic stays single-sourced
 * on the persisted set, so one extra read cannot change whether a converge
 * applies.
 */
export function driftAgainstLive(persisted: string, live: string): RuleSpec[] {
  const persistedSet = new Set(parseRuleset(persisted));
  return [...new Set(parseRuleset(live))].filter((rule) => !persistedSet.has(rule));
}

/** Section markers for the one-shot snapshot read (see `snapshotCommand`). */
const SECTION = '#CELILO-SECTION';
const PREV_PRESENT = '#CELILO-PREV-PRESENT';

/**
 * One command that reads everything the diff needs in a single round trip: the
 * persisted ruleset, the retained previous render (with an explicit
 * present/absent marker, so "absent" is never confused with "empty"), and the
 * live kernel table for the drift warning.
 */
export function snapshotCommand(rulesPath: string): string {
  return [
    `echo '${SECTION} persisted'`,
    `cat ${rulesPath} 2>/dev/null || true`,
    `echo '${SECTION} previous'`,
    `if [ -f ${rulesPath}.celilo-prev ]; then echo '${PREV_PRESENT}'; cat ${rulesPath}.celilo-prev; fi`,
    `echo '${SECTION} live'`,
    'iptables-save 2>/dev/null || true',
  ].join('; ');
}

export interface ConvergeSnapshot {
  persisted: string;
  /** null when no previous render is retained on the box (bootstrap). */
  previous: string | null;
  live: string;
}

/** Split `snapshotCommand`'s stdout back into its three sections. */
export function parseSnapshot(stdout: string): ConvergeSnapshot {
  const sections: Record<string, string[]> = { persisted: [], previous: [], live: [] };
  let current = '';
  let previousPresent = false;
  for (const line of stdout.split('\n')) {
    if (line.startsWith(SECTION)) {
      current = line.slice(SECTION.length).trim();
      continue;
    }
    if (line.trim() === PREV_PRESENT) {
      previousPresent = true;
      continue;
    }
    sections[current]?.push(line);
  }
  return {
    persisted: sections.persisted.join('\n'),
    previous: previousPresent ? sections.previous.join('\n') : null,
    live: sections.live.join('\n'),
  };
}
