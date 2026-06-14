#!/usr/bin/env bun
/**
 * Issue-database integrity gate.
 *
 * Validates every ticket in v2/issues/ (and v2/issues/archive/) against the
 * schema in v2/ISSUE_DATABASE.md. Catches the defect classes the 2026-06 sweep
 * surfaced: unparseable YAML (53 files), duplicate ids (ISS-0035), self- and
 * dangling related.issues refs, and missing required fields.
 *
 *   bun scripts/lint-issues.ts        # exits non-zero on any error
 *
 * Reuses the `yaml` parser (root devDep). No network, no other deps.
 */

import { parse } from 'yaml';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ACTIVE_DIR = 'v2/issues';
const ARCHIVE_DIR = 'v2/issues/archive';

const REQUIRED_FIELDS = [
  'id',
  'title',
  'status',
  'category',
  'severity',
  'created',
  'summary',
  'scope',
  'acceptance',
] as const;
const STATUS = new Set(['open', 'in-progress', 'resolved', 'wontfix']);
const SEVERITY = new Set(['low', 'medium', 'high']);
const ID_RE = /^ISS-\d{4}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface Ticket {
  file: string;
  dir: string;
  data: Record<string, unknown> | null;
  parseError?: string;
}

function loadDir(dir: string): Ticket[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => {
      const raw = readFileSync(join(dir, f), 'utf8');
      try {
        return { file: f, dir, data: parse(raw) as Record<string, unknown> };
      } catch (e) {
        return { file: f, dir, data: null, parseError: (e as Error).message.split('\n')[0] };
      }
    });
}

const errors: string[] = [];
const err = (file: string, msg: string) => errors.push(`${file}: ${msg}`);

const tickets = [...loadDir(ACTIVE_DIR), ...loadDir(ARCHIVE_DIR)];

// Pass 1: parse + build the id index (for ref resolution + dup detection).
const idToFiles = new Map<string, string[]>();
for (const t of tickets) {
  if (t.parseError) {
    err(t.file, `YAML parse error — ${t.parseError}`);
    continue;
  }
  const id = t.data?.id;
  if (typeof id === 'string') idToFiles.set(id, [...(idToFiles.get(id) ?? []), t.file]);
}
for (const [id, files] of idToFiles) {
  if (files.length > 1) err(files.join(' & '), `duplicate id ${id}`);
}

// Pass 2: per-ticket schema checks (skip files that didn't parse).
for (const t of tickets) {
  if (!t.data) continue;
  const d = t.data;
  const idHint = typeof d.id === 'string' ? d.id : t.file;

  for (const field of REQUIRED_FIELDS) {
    if (d[field] === undefined || d[field] === null || d[field] === '') {
      err(t.file, `missing required field \`${field}\``);
    }
  }

  if (typeof d.id === 'string') {
    if (!ID_RE.test(d.id)) err(t.file, `id "${d.id}" is not ISS-NNNN`);
    if (!t.file.startsWith(`${d.id}-`)) err(t.file, `filename does not match id ${d.id}`);
  }
  if (typeof d.status === 'string' && !STATUS.has(d.status)) {
    err(t.file, `status "${d.status}" not in {${[...STATUS].join(', ')}}`);
  }
  if (typeof d.severity === 'string' && !SEVERITY.has(d.severity)) {
    err(t.file, `severity "${d.severity}" not in {${[...SEVERITY].join(', ')}}`);
  }
  if (typeof d.created === 'string' && !DATE_RE.test(d.created)) {
    err(t.file, `created "${d.created}" is not YYYY-MM-DD`);
  }

  const related = d.related as { issues?: unknown } | undefined;
  if (related && Array.isArray(related.issues)) {
    for (const ref of related.issues) {
      if (typeof ref !== 'string' || !ID_RE.test(ref)) {
        err(t.file, `related.issues entry "${String(ref)}" is not ISS-NNNN`);
      } else if (ref === idHint) {
        err(t.file, `related.issues references itself (${ref})`);
      } else if (!idToFiles.has(ref)) {
        err(t.file, `related.issues references unknown id ${ref}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`✘ issue-db integrity: ${errors.length} problem(s) in ${tickets.length} tickets\n`);
  for (const e of errors.sort()) console.error('  ' + e);
  process.exit(1);
}
console.log(`✓ issue-db integrity: ${tickets.length} tickets valid`);
