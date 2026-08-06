import { afterEach, describe, expect, it } from 'bun:test';
import { renderCeliloMark } from '../src/widget/render-celilo-mark';
import {
  drawCallCount,
  filledTexts,
  flushFrames,
  installDom,
  pendingFrames,
  rafScheduled,
  tick,
  uninstallDom,
} from './dom-harness';

afterEach(uninstallDom);

const SMALL = { width: 128, height: 48, streams: 12 } as const;

describe('renderCeliloMark — lifecycle', () => {
  it('mounts a layered canvas structure into the container', () => {
    installDom();
    const container = document.createElement('div');
    const handle = renderCeliloMark(container, { ...SMALL, seed: 1 });

    expect(container.children.length).toBe(1);
    const wrap = container.children[0];
    expect(wrap.children.length).toBe(2); // trace + head canvas
    expect(wrap.children[0].tagName).toBe('CANVAS');
    expect(wrap.children[1].tagName).toBe('CANVAS');

    handle.destroy();
  });

  it('paints the mark, then runs the steady-state pulse loop', async () => {
    installDom();
    const container = document.createElement('div');
    const handle = renderCeliloMark(container, { ...SMALL, seed: 1 });

    await tick(); // let the async font-load/generate boot reach play()
    flushFrames(); // drain the paint-in; the pulse loop keeps rescheduling

    expect(drawCallCount()).toBeGreaterThan(0); // something was actually drawn
    expect(rafScheduled()).toBeGreaterThan(1); // paint scheduled, then pulse

    handle.destroy();
  });

  it('destroy() tears down the rAF loop and removes the canvases', async () => {
    installDom();
    const container = document.createElement('div');
    const handle = renderCeliloMark(container, { ...SMALL, seed: 1 });

    await tick();
    flushFrames();

    const scheduledBeforeDestroy = rafScheduled();
    handle.destroy();

    expect(container.children.length).toBe(0); // canvases removed
    expect(pendingFrames()).toBe(0); // the live frame was cancelled

    // nothing reschedules after destroy
    flushFrames();
    expect(rafScheduled()).toBe(scheduledBeforeDestroy);
  });

  it('honors prefers-reduced-motion: paints once, no perpetual pulse', async () => {
    installDom({ reducedMotion: true });
    const container = document.createElement('div');
    const handle = renderCeliloMark(container, { ...SMALL, seed: 2 });

    await tick();
    flushFrames();

    expect(drawCallCount()).toBeGreaterThan(0); // it still paints the static mark
    expect(pendingFrames()).toBe(0); // but the loop drained — no steady-state pulse

    handle.destroy();
  });
});

describe('renderCeliloMark — seed handle', () => {
  it('exposes the resolved seed and re-resolves on setOptions', async () => {
    installDom();
    const container = document.createElement('div');
    const handle = renderCeliloMark(container, { ...SMALL, seed: 42 });
    expect(handle.seed).toBe(42);

    handle.setOptions({ seed: 7 });
    await tick();
    expect(handle.seed).toBe(7);

    handle.destroy();
  });
});

describe('renderCeliloMark — wordmark text', () => {
  it('stamps an explicit empty text as nothing, not the preset wordmark', async () => {
    installDom();
    const container = document.createElement('div');
    // A bare curtain (tango-nexus' gutter strips) asks for no wordmark. `||`
    // treated '' as absent and silently stamped `celilo` across it.
    const handle = renderCeliloMark(container, { ...SMALL, seed: 3, text: '' });
    await tick();
    expect(filledTexts()).not.toContain('celilo');
    handle.destroy();
  });

  it('still falls back to the preset wordmark when text is omitted', async () => {
    installDom();
    const container = document.createElement('div');
    const handle = renderCeliloMark(container, { ...SMALL, seed: 3 });
    await tick();
    expect(filledTexts()).toContain('celilo');
    handle.destroy();
  });
});

describe('pulse laneFraction', () => {
  // steady-state pulse draws per frame, measured over a fixed frame window
  async function pulseDrawDelta(laneFraction: number): Promise<number> {
    installDom();
    const container = document.createElement('div');
    const handle = renderCeliloMark(container, {
      ...SMALL,
      seed: 1,
      pulse: { intensity: 0.6, density: 0.6, color: '#fff', speed: 1, laneFraction },
    });
    await tick();
    flushFrames(); // drain the paint-in; what follows is pure pulse loop
    const before = drawCallCount();
    flushFrames(20);
    const delta = drawCallCount() - before;
    handle.destroy();
    return delta;
  }

  it('gating lanes draws fewer pulses than the full field', async () => {
    const full = await pulseDrawDelta(1);
    uninstallDom(); // fresh DOM for the second run; afterEach handles the last
    const gated = await pulseDrawDelta(0);
    expect(gated).toBeLessThan(full);
    expect(gated).toBeGreaterThan(0); // the loop itself still runs (ring fills)
  });
});
