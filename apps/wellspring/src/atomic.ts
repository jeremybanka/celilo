/**
 * §5.2 — the one way this tool writes a file.
 *
 * Every file wellspring keeps (the findings store, the undo stack, the fleet
 * cache) is a whole JSON document that is only ever replaced, never appended
 * to. Written with a plain `writeFileSync` that is a **truncate followed by a
 * write**, and a reader that arrives between the two gets a valid file
 * containing half a document.
 *
 * The menu bar made that reachable: a plugin tick runs every minute and an
 * operator can run `ws` at any moment, so two processes write the same paths
 * with no coordination. Last-write-wins is fine here — losing one `lastSeen` is
 * nothing. A torn file is not fine, and it fails **silently in the worst
 * direction**: `loadStore` treats an unparseable store as an EMPTY one, so a
 * tear discards every `firstSeen` and every fault's grace window restarts from
 * zero, with nothing anywhere reporting it.
 *
 * `rename(2)` within a directory is atomic: a reader sees either the old file
 * or the new one, never a partial. So write a temp file, then rename over.
 *
 * ponytail: no `fsync`. This protects against a CONCURRENT READER, which is the
 * failure that exists here. Surviving a power cut mid-write would need the
 * fsync-then-rename-then-fsync-the-directory dance, and none of these files is
 * worth reconstructing after a crash — they are a cache, a grace window, and an
 * undo list, each rebuilt by running the tool again.
 */

import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * I/O — replace a file's contents, atomically from a reader's point of view.
 *
 * Never throws: every caller here is a best-effort write whose failure must
 * degrade the next run rather than fail this one. Returns whether it worked,
 * because ONE caller — `performAction` recording an inverse — treats a failed
 * write as a reason not to act at all.
 */
export function writeAtomic(path: string, contents: string, mode = 0o600): boolean {
  // Per-process, so two writers cannot collide on the temp name itself and
  // rename each other's half-written file into place.
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, contents, { mode });
    renameSync(temp, path);
    return true;
  } catch {
    try {
      // A temp file survives only if the RENAME failed. Leaving it would litter
      // the state directory once per failed run, forever.
      unlinkSync(temp);
    } catch {
      // It was never created. Nothing to clean up.
    }
    return false;
  }
}
