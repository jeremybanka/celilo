import { describe, expect, it } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import type { ImageLike } from '../src/core/image';
import { renderRaceFinal } from '../src/render/raster';
import { runRace } from '../src/sim/runner';
import { loadFixturePNG } from './helpers';

function writePNG(img: ImageLike, path: string): void {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data.buffer.slice(0));
  writeFileSync(path, PNG.sync.write(png));
}

describe('integration: acceptance race renders over the real board', () => {
  it('UL->LR run produces a denser board with junction nodes', () => {
    const base = loadFixturePNG('reference-images/board_environment.png');
    const { race, cycles, junctions, impacts } = runRace(base, {
      seed: 13,
      startMode: 'upper_left',
      n: 10,
      respawns: 40,
      maxSteps: 800,
    });
    const out = renderRaceFinal(base, race);
    writePNG(out, '/tmp/pcb_strong_magnetism.png');

    expect(cycles).toBeGreaterThan(10); // respawns kicked in
    expect(race.events.length).toBeGreaterThan(100); // a real animation timeline
    expect(junctions + impacts).toBeGreaterThan(0); // riders terminate with nodes
    expect(out.width).toBe(base.width);
  });
});
