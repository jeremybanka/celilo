import { describe, expect, it } from 'bun:test';
import { type DiagramSpec, generateDiagram } from '../src/gen/diagram';

// the celilo-website "ecosystem" spec (slide 2) — used as a realistic fixture.
const ECOSYSTEM: DiagramSpec = {
  nodes: [
    { id: 'u1', col: 0, row: 0, mini: true },
    { id: 'u2', col: 0, row: 1, mini: true },
    { id: 'u3', col: 0, row: 2, mini: true },
    { id: 'u4', col: 0, row: 3, mini: true },
    { id: 'u5', col: 0, row: 4, mini: true },
    { id: 'firewall', label: 'Firewall', col: 1, row: 2 },
    { id: 'web', label: 'Web Server', col: 2, row: 2 },
    { id: 'app', label: 'Your app', col: 3, row: 2, emphasis: true },
    { id: 'auth', label: 'Authentication', col: 3, row: 1 },
    { id: 'db', label: 'Database', col: 4, row: 2 },
    { id: 'monitoring', label: 'Monitoring', col: 3, row: 3 },
    { id: 'backup', label: 'Backup', col: 5, row: 2 },
  ],
  edges: [
    { from: 'u1', to: 'firewall' },
    { from: 'u2', to: 'firewall' },
    { from: 'u3', to: 'firewall' },
    { from: 'u4', to: 'firewall' },
    { from: 'u5', to: 'firewall' },
    { from: 'firewall', to: 'web' },
    { from: 'web', to: 'app' },
    { from: 'app', to: 'auth' },
    { from: 'app', to: 'db' },
    { from: 'app', to: 'monitoring' },
    { from: 'db', to: 'backup' },
  ],
};

const W = 1280;
const H = 640;

// Each segment is horizontal, vertical, or 45° — within one router step (2px).
// autoroute routes on a step grid and `simplifyCollinear` rounds near-axis runs
// to an axis when merging, so a clean trace can carry a ≤1-step minor jog. This
// asserts the engine's real contract (crisp 45/90 ± one step), which still
// rejects genuine off-axis spaghetti (e.g. a 50×30 segment).
const STEP = 2;
const is45or90 = (seg: [number, number][]): boolean =>
  seg.slice(1).every((p, i) => {
    const dx = Math.abs(p[0] - seg[i][0]);
    const dy = Math.abs(p[1] - seg[i][1]);
    return dx === 0 || dy === 0 || dx === dy || Math.min(dx, dy) <= STEP;
  });

describe('generateDiagram', () => {
  it('produces one component + node box per spec node', () => {
    const r = generateDiagram(W, H, ECOSYSTEM);
    expect(r.components.length).toBe(ECOSYSTEM.nodes.length);
    expect(r.nodes.length).toBe(ECOSYSTEM.nodes.length);
  });

  it('routes every edge', () => {
    const r = generateDiagram(W, H, ECOSYSTEM);
    expect(r.attempted).toBe(ECOSYSTEM.edges.length);
    expect(r.routed).toBe(ECOSYSTEM.edges.length);
    expect(r.traces.length).toBe(ECOSYSTEM.edges.length);
  });

  it('gives each node exactly as many pins as it has incident edges', () => {
    const r = generateDiagram(W, H, ECOSYSTEM);
    const degree = new Map<string, number>();
    for (const e of ECOSYSTEM.edges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    }
    for (let i = 0; i < r.components.length; i++) {
      const id = r.nodes[i].id;
      expect(r.components[i].pins.length).toBe(degree.get(id) ?? 0);
    }
    // the firewall is the fan-in hub: 5 users + web = 6 pins
    const fw = r.components[r.nodes.findIndex((n) => n.id === 'firewall')];
    expect(fw.pins.length).toBe(6);
  });

  it('routes obey 45/90 geometry', () => {
    const r = generateDiagram(W, H, ECOSYSTEM);
    for (const t of r.traces) expect(is45or90(t.pts)).toBe(true);
  });

  it('carries emphasis + mini flags onto the node boxes', () => {
    const r = generateDiagram(W, H, ECOSYSTEM);
    const app = r.nodes.find((n) => n.id === 'app');
    expect(app?.emphasis).toBe(true);
    expect(r.nodes.filter((n) => n.mini).length).toBe(5);
  });

  it('chipScale grows labeled chips (more room for larger type)', () => {
    const widthOfApp = (cs: number): number => {
      const r = generateDiagram(W, H, ECOSYSTEM, { chipScale: cs });
      const app = r.nodes.find((n) => n.id === 'app');
      if (!app) throw new Error('app node missing');
      return app.body[2] - app.body[0];
    };
    expect(widthOfApp(1.6)).toBeGreaterThan(widthOfApp(1));
  });

  it('is deterministic (same spec → identical traces)', () => {
    const a = generateDiagram(W, H, ECOSYSTEM);
    const b = generateDiagram(W, H, ECOSYSTEM);
    expect(JSON.stringify(a.traces)).toBe(JSON.stringify(b.traces));
  });

  it('keeps chips inside the canvas', () => {
    const r = generateDiagram(W, H, ECOSYSTEM);
    for (const n of r.nodes) {
      expect(n.body[0]).toBeGreaterThanOrEqual(0);
      expect(n.body[1]).toBeGreaterThanOrEqual(0);
      expect(n.body[2]).toBeLessThanOrEqual(W);
      expect(n.body[3]).toBeLessThanOrEqual(H);
    }
  });
});
