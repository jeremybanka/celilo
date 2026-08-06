// diagram.ts — a DETERMINISTIC schematic generator (sibling of board.ts's random
// generator). Given a grid layout of labeled nodes + a fixed edge list, it places
// chips at their grid cells, gives each the pins its edges need, stamps them as
// obstacles, and routes every edge with the same DRC-aware autorouter board uses.
// Pure + DOM-free; the widget layer renders chips/traces/labels.

import { autoroute } from '../core/autorouter';
import type { BBox, Point, Polyline } from '../core/types';
import type { SimEvent } from '../sim/lightcycle';
import type { Component, Pin } from './components';
import { traceToEvents } from './events';
import { discInto, rectInto, stampLineInto } from './stamp';

const PITCH = 16; // min spacing between pins on a side
const PAD_OFF = 9; // pad distance outside the body edge (matches components.ts)
const PAD_R = 3; // pad disc radius

export interface DiagramNode {
  id: string;
  label?: string; // omitted for mini nodes (the user crowd)
  col: number;
  row: number;
  emphasis?: boolean; // brighter chip + ring (the hub)
  mini?: boolean; // small unlabeled chip (e.g. a 'user')
}
export interface DiagramEdge {
  from: string; // node id
  to: string; // node id
}
export interface DiagramSpec {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

// per-node render metadata (parallel to `components`), for labels + emphasis.
export interface DiagramNodeBox {
  id: string;
  label?: string;
  body: BBox;
  center: Point;
  emphasis: boolean;
  mini: boolean;
}
export interface DiagramTrace {
  pts: Polyline;
  w: number;
}
export interface DiagramResult {
  W: number;
  H: number;
  components: Component[]; // body + pins, for render/raster.drawComponent
  nodes: DiagramNodeBox[]; // parallel to components, for label/emphasis drawing
  traces: DiagramTrace[];
  events: SimEvent[];
  routed: number; // edges successfully routed
  attempted: number; // total edges
  blocked: Uint8Array; // final obstacle map (chips + pads + traces, dilated) for ground-fill
}

export interface DiagramOptions {
  clearance?: number;
  step?: number;
  /** outer padding from the canvas edges, fraction of W/H (default 0.06) */
  margin?: number;
  /** estimated px width per label char, for chip sizing (font-fitted by the widget) */
  charW?: number;
  /** scales labeled chip dimensions so larger type has room (default 1; clamped to the cell) */
  chipScale?: number;
}

type Side = 'left' | 'right' | 'top' | 'bottom';

// which side of `node` faces `other`, using grid coords (columns dominate so the
// user crowd at the same column all land on one side as a clean vertical fan).
function sideToward(node: DiagramNode, other: DiagramNode): Side {
  if (other.col !== node.col) return other.col < node.col ? 'left' : 'right';
  return other.row < node.row ? 'top' : 'bottom';
}

const DIR: Record<Side, Point> = {
  left: [-1, 0],
  right: [1, 0],
  top: [0, -1],
  bottom: [0, 1],
};

export function generateDiagram(
  W: number,
  H: number,
  spec: DiagramSpec,
  opts: DiagramOptions = {},
): DiagramResult {
  const { clearance = 5, step = 2, margin = 0.04, charW = 8.5, chipScale = 1 } = opts;

  const byId = new Map(spec.nodes.map((n) => [n.id, n]));

  // --- grid → pixel cell geometry ---
  const cols = spec.nodes.map((n) => n.col);
  const rows = spec.nodes.map((n) => n.row);
  const minCol = Math.min(...cols);
  const maxCol = Math.max(...cols);
  const minRow = Math.min(...rows);
  const maxRow = Math.max(...rows);
  const mx = Math.round(W * margin);
  const my = Math.round(H * margin);
  const cellW = (W - 2 * mx) / (maxCol - minCol + 1);
  const spanRow = maxRow - minRow;
  // Columns are centered in their cells; rows are EDGE-ANCHORED — the top row
  // hugs the top margin and the bottom row the bottom, with the rest evenly
  // between. This avoids a half-cell of empty board above/below the outer rows
  // (e.g. the sparse user-crowd rows) padding out the canvas height.
  const centerOf = (n: DiagramNode): Point => [
    Math.round(mx + (n.col - minCol + 0.5) * cellW),
    spanRow === 0
      ? Math.round(H / 2)
      : Math.round(my + ((n.row - minRow) / spanRow) * (H - 2 * my)),
  ];

  // --- group each node's edges by side, sorted along the side so traces don't cross ---
  interface SideEdge {
    edgeIndex: number;
    other: DiagramNode;
  }
  const sidesOf = new Map<string, Record<Side, SideEdge[]>>();
  for (const n of spec.nodes) sidesOf.set(n.id, { left: [], right: [], top: [], bottom: [] });
  spec.edges.forEach((e, edgeIndex) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) return;
    sidesOf.get(a.id)?.[sideToward(a, b)].push({ edgeIndex, other: b });
    sidesOf.get(b.id)?.[sideToward(b, a)].push({ edgeIndex, other: a });
  });
  for (const groups of sidesOf.values()) {
    // order left/right pins by the neighbour's row; top/bottom by its column.
    groups.left.sort((p, q) => p.other.row - q.other.row);
    groups.right.sort((p, q) => p.other.row - q.other.row);
    groups.top.sort((p, q) => p.other.col - q.other.col);
    groups.bottom.sort((p, q) => p.other.col - q.other.col);
  }

  // --- size each chip to fit its label AND its pins, then place pins on edges ---
  const components: Component[] = [];
  const nodeBoxes: DiagramNodeBox[] = [];
  // map (edgeIndex, nodeId) -> the Pin used, so routing knows each endpoint.
  const pinFor = new Map<string, Pin>();
  const pk = (edgeIndex: number, nodeId: string): string => `${edgeIndex}:${nodeId}`;

  for (const n of spec.nodes) {
    const [cx, cy] = centerOf(n);
    const g = sidesOf.get(n.id) ?? { left: [], right: [], top: [], bottom: [] };
    const vertPins = Math.max(g.left.length, g.right.length);
    const horizPins = Math.max(g.top.length, g.bottom.length);

    let bw: number;
    let bh: number;
    if (n.mini) {
      bw = 16;
      bh = 16;
    } else {
      const labelW = ((n.label?.length ?? 4) * charW + 22) * chipScale;
      bw = Math.max(70 * chipScale, labelW, horizPins * PITCH);
      bh = Math.max(38 * chipScale, vertPins * PITCH);
    }
    // NOTE: chips are intentionally NOT clamped to the cell — chipScale is
    // allowed to grow them past the cell (the widget exposes it as a size knob).
    // At scale 1 a label-sized chip sits comfortably inside its cell.
    const body: BBox = [
      Math.round(cx - bw / 2),
      Math.round(cy - bh / 2),
      Math.round(cx + bw / 2),
      Math.round(cy + bh / 2),
    ];

    const pins: Pin[] = [];
    // snap pin coords to the router's step grid so the autoroute endpoints
    // (which it pins to the exact A/B) stay 45/90-aligned with no end jog.
    const snap = (v: number): number => Math.round(v / step) * step;
    const placeSide = (side: Side, items: SideEdge[]): void => {
      const dir = DIR[side];
      items.forEach((it, i) => {
        const f = (i + 1) / (items.length + 1); // even fraction along the side
        let pos: Point;
        if (side === 'left') pos = [snap(body[0] - PAD_OFF), snap(body[1] + f * bh)];
        else if (side === 'right') pos = [snap(body[2] + PAD_OFF), snap(body[1] + f * bh)];
        else if (side === 'top') pos = [snap(body[0] + f * bw), snap(body[1] - PAD_OFF)];
        else pos = [snap(body[0] + f * bw), snap(body[3] + PAD_OFF)];
        const pin: Pin = { pos, dir };
        pins.push(pin);
        pinFor.set(pk(it.edgeIndex, n.id), pin);
      });
    };
    placeSide('left', g.left);
    placeSide('right', g.right);
    placeSide('top', g.top);
    placeSide('bottom', g.bottom);

    const bbox: BBox = [
      body[0] - PAD_OFF - 2,
      body[1] - PAD_OFF - 2,
      body[2] + PAD_OFF + 2,
      body[3] + PAD_OFF + 2,
    ];
    components.push({ kind: n.mini ? 'passive' : 'quad', body, bbox, pins });
    nodeBoxes.push({
      id: n.id,
      label: n.label,
      body,
      center: [cx, cy],
      emphasis: !!n.emphasis,
      mini: !!n.mini,
    });
  }

  // --- stamp all chip bodies + pads as obstacles ---
  const copper = new Uint8Array(W * H);
  const blocked = new Uint8Array(W * H);
  for (const c of components) {
    rectInto(copper, W, H, c.body[0], c.body[1], c.body[2], c.body[3]);
    rectInto(
      blocked,
      W,
      H,
      c.body[0] - clearance,
      c.body[1] - clearance,
      c.body[2] + clearance,
      c.body[3] + clearance,
    );
    for (const p of c.pins) {
      discInto(copper, W, H, p.pos[0], p.pos[1], PAD_R);
      discInto(blocked, W, H, p.pos[0], p.pos[1], PAD_R + clearance);
    }
  }
  const clear = (x: number, y: number): boolean =>
    x >= clearance &&
    y >= clearance &&
    x < W - clearance &&
    y < H - clearance &&
    !blocked[y * W + x];

  // --- route every edge, accumulating obstacles so later traces avoid earlier ---
  const traces: DiagramTrace[] = [];
  const events: SimEvent[] = [];
  let routed = 0;
  spec.edges.forEach((e, edgeIndex) => {
    const aPin = pinFor.get(pk(edgeIndex, e.from));
    const bPin = pinFor.get(pk(edgeIndex, e.to));
    if (!aPin || !bPin) return;
    const path = autoroute(aPin.pos, bPin.pos, clear, W, H, { clearance, step, turbulence: 0 });
    if (!path) return;
    // thin (1) for the user fan-in, medium (2) for the deployment spine.
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    const w = a?.mini || b?.mini ? 1 : 2;
    stampLineInto(copper, W, H, path, w);
    stampLineInto(blocked, W, H, path, w + clearance);
    traces.push({ pts: path, w });
    events.push(...traceToEvents(path, w, spec.nodes.length + edgeIndex, edgeIndex));
    routed++;
  });

  return {
    W,
    H,
    components,
    nodes: nodeBoxes,
    traces,
    events,
    routed,
    attempted: spec.edges.length,
    blocked,
  };
}
