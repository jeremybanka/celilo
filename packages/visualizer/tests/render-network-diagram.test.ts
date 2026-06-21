import { afterEach, describe, expect, it } from 'bun:test';
import type { DiagramSpec } from '../src/gen/diagram';
import { renderNetworkDiagram } from '../src/widget/render-network-diagram';
import {
  drawCallCount,
  flushFrames,
  installDom,
  pendingFrames,
  tick,
  uninstallDom,
} from './dom-harness';

afterEach(uninstallDom);

const SPEC: DiagramSpec = {
  nodes: [
    { id: 'u1', col: 0, row: 0, mini: true },
    { id: 'fw', label: 'Firewall', col: 1, row: 0 },
    { id: 'app', label: 'Your app', col: 2, row: 0, emphasis: true },
  ],
  edges: [
    { from: 'u1', to: 'fw' },
    { from: 'fw', to: 'app' },
  ],
};

describe('renderNetworkDiagram — lifecycle', () => {
  it('mounts layered canvases and an aria description', () => {
    installDom();
    const el = document.createElement('div');
    // startWhenVisible: false so it paints without an IntersectionObserver tick
    const h = renderNetworkDiagram(el, SPEC, { startWhenVisible: false, width: 400, height: 200 });
    const wrap = el.children[0];
    expect(wrap.children.length).toBe(2);
    expect(wrap.children[0].tagName).toBe('CANVAS');
    expect(el.getAttribute('role')).toBe('img');
    const aria = el.getAttribute('aria-label') ?? '';
    expect(aria).toContain('Firewall');
    expect(aria).toContain('Your app');
    expect(aria).toContain('→');
    h.destroy();
  });

  it('paints (chips + routed edges + labels) then settles', async () => {
    installDom();
    const el = document.createElement('div');
    const h = renderNetworkDiagram(el, SPEC, { startWhenVisible: false, width: 400, height: 200 });
    await tick(); // ensureFontLoaded().then(paint)
    flushFrames();
    expect(drawCallCount()).toBeGreaterThan(0);
    h.destroy();
  });

  it('destroy() removes the canvases and stops the loop', async () => {
    installDom();
    const el = document.createElement('div');
    const h = renderNetworkDiagram(el, SPEC, { startWhenVisible: false, width: 400, height: 200 });
    await tick();
    flushFrames();
    h.destroy();
    expect(el.children.length).toBe(0);
    expect(pendingFrames()).toBe(0);
  });
});
