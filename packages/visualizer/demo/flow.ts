// flow.ts — the /flow route: a word, rendered as the negative space in smooth
// water. Deliberately narrower than the main demo: geometry is always "smooth"
// (no 45/90 snap), the obstacle is always the text, and the snap-only knobs
// (clearance, connect-at-obstacle) are omitted because they do nothing here, and
// pooling because in smooth mode it shears the outflow band sideways rather than
// filling it (its pool seeds only reach the 45/90 path).

import { type ImageLike, makeImage } from '../src/core/image';
import { type Palette, type RGB } from '../src/core/types';
import { type FlowDir, generateFlow } from '../src/gen/flow';
import { drawObstacleMask } from '../src/render/raster';
import { Animator } from '../src/widget/animator';
import { CELILO_MARK_PRESET, type CeliloMarkOptions } from '../src/widget/preset';
import { buildTextMask, ensureFontLoaded } from '../src/widget/text-mask';
import { colorInput, select, slider, textInput } from './controls';

const W = 1024;
const H = 360;

// Families declared via @font-face in style.css. Add a font: drop the file in
// demo/fonts/, add an @font-face per weight there, add the name here.
const BUNDLED_FONTS = ['Theia', 'Fira Sans'];
// macOS system families — no declaration needed, but only the bundled ones are
// guaranteed to exist on another machine.
const SYSTEM_FONTS = [
  'Helvetica',
  'Futura',
  'Optima',
  'Didot',
  'Baskerville',
  'Copperplate',
  'Gill Sans',
  'Impact',
  'Georgia',
  'Courier New',
  'Menlo',
  'Papyrus',
];
const FONTS = [...BUNDLED_FONTS, ...SYSTEM_FONTS];

// [board, trace] — the rest of the Palette derives from these two (paletteFrom).
const PALETTES: Record<string, [string, string]> = {
  'celilo dark': ['#04282e', '#46c8dc'],
  'celilo light': ['#e0e7ea', '#287891'],
  ember: ['#2a0f06', '#ff7a30'],
  moss: ['#07200f', '#6fd08c'],
  violet: ['#16082a', '#b47cff'],
  gold: ['#241a05', '#ffc44d'],
  ice: ['#0b1a2e', '#8fd3ff'],
  blueprint: ['#0d2b4a', '#7fb3e0'],
  mono: ['#101010', '#d0d0d0'],
  sepia: ['#f2e8d5', '#7a5230'],
};

const hexToRgb = (h: string): RGB => [
  Number.parseInt(h.slice(1, 3), 16),
  Number.parseInt(h.slice(3, 5), 16),
  Number.parseInt(h.slice(5, 7), 16),
];
const mix = (a: RGB, b: RGB, t: number): RGB => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];
const rgbToHex = (c: RGB): string =>
  `#${c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
const luminance = (c: RGB): number => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;

// Two colours are enough: everything else is a mix of board and trace, pushed
// AWAY from the board (toward white on a dark board, black on a light one) so
// the rare thick streams stay the most prominent either way. Reproduces both
// hand-tuned DARK_PALETTE and LIGHT_PALETTE to within a few points.
function paletteFrom(board: RGB, trace: RGB): Palette {
  const extreme: RGB = luminance(board) < 0.5 ? [255, 255, 255] : [0, 0, 0];
  return {
    board,
    trace,
    pad: mix(trace, extreme, 0.45),
    coreMin: 130,
    brightMin: 190,
    shades: [mix(board, trace, 0.55), mix(board, trace, 0.9), mix(trace, extreme, 0.5)],
    hatch: mix(board, trace, 0.25),
    stone: mix(board, trace, 0.2),
    stoneRim: trace,
  };
}

const panel = document.getElementById('panel') as HTMLElement;
const stage = document.getElementById('stage') as HTMLElement;

const wrap = document.createElement('div');
wrap.className = 'canvas-wrap';
const traceCanvas = document.createElement('canvas');
const headCanvas = document.createElement('canvas');
headCanvas.id = 'overlay';
wrap.append(traceCanvas, headCanvas);
stage.append(wrap);

const traceCtx = traceCanvas.getContext('2d', { willReadFrequently: true })!;
const headCtx = headCanvas.getContext('2d')!;
const animator = new Animator(traceCtx, headCtx);

const title = document.createElement('h1');
title.textContent = 'FLOW';
const sub = document.createElement('p');
sub.className = 'sub';
sub.textContent = 'a word in smooth water';
panel.append(title, sub);

const cText = textInput('text', 'celilo');
const cFont = select('font', FONTS, 'Theia');
const cFontWeight = slider('font weight', 100, 900, 100, 400);
const cSeed = slider('seed', 0, 999, 1, 13);
const cStreams = slider('streams', 8, 500, 1, 250);
const cFlowDir = select('flow', ['falls', 'river', 'diagonal'], 'falls');
const cTurbulence = slider('turbulence', 0, 100, 1, 0, (v) => `${v}%`);
const cBright = slider('bright/thick %', 0, 50, 1, 10, (v) => `${v}%`);
const cJunctions = slider('junction nodes', 0, 100, 1, 40, (v) => (v ? `${v}%` : 'off'));
const cLee = slider('lee fill (behind text)', 0, 100, 1, 100, (v) => (v ? `${v}%` : 'off'));
const cTextOpacity = slider('text opacity', 0, 100, 1, 21, (v) => `${v}%`);
const cTextFill = colorInput('text fill', '#0e3f49');
const cTextOutline = colorInput('text outline', '#46c8dc');
const cSpeed = slider('paint speed', 1, 24, 1, 1, (v) => `${v}x`);
const cPalette = select('palette', Object.keys(PALETTES), 'celilo dark');
const cBoard = colorInput('board colour', PALETTES['celilo dark'][0]);
const cTrace = colorInput('trace colour', PALETTES['celilo dark'][1]);

for (const c of [
  cText,
  cFont,
  cFontWeight,
  cSeed,
  cStreams,
  cFlowDir,
  cTurbulence,
  cBright,
  cJunctions,
  cLee,
  cTextOpacity,
  cTextFill,
  cTextOutline,
  cSpeed,
  cPalette,
  cBoard,
  cTrace,
])
  panel.append(c.el);

const theme = (): Palette => ({
  ...paletteFrom(hexToRgb(cBoard.get()), hexToRgb(cTrace.get())),
  stone: hexToRgb(cTextFill.get()),
  stoneRim: hexToRgb(cTextOutline.get()),
});

// Panel chrome follows the board, so a light board doesn't leave unreadable
// dark-on-dark controls. Derived, not a separate toggle to keep in sync.
function syncChrome(): void {
  document.body.classList.toggle('light', luminance(hexToRgb(cBoard.get())) >= 0.5);
}
cPalette.el.querySelector('select')!.addEventListener('change', () => {
  const [board, trace] = PALETTES[cPalette.get()];
  cBoard.set(board);
  cTrace.set(trace);
  // seed the text colours from the preset's derived defaults; they stay
  // independently overridable afterwards.
  const d = paletteFrom(hexToRgb(board), hexToRgb(trace));
  cTextFill.set(rgbToHex(d.stone));
  cTextOutline.set(rgbToHex(d.stoneRim));
  syncChrome();
});
cBoard.el.querySelector('input')!.addEventListener('input', syncChrome);

const row = document.createElement('div');
row.className = 'row';
const runBtn = document.createElement('button');
runBtn.textContent = 'RUN';
const rerollBtn = document.createElement('button');
rerollBtn.className = 'ghost';
rerollBtn.textContent = 'REROLL';
const exportBtn = document.createElement('button');
exportBtn.className = 'ghost';
exportBtn.textContent = 'EXPORT PNG';
row.append(runBtn, rerollBtn, exportBtn);
panel.append(row);

const row2 = document.createElement('div');
row2.className = 'row';
const exportCfgBtn = document.createElement('button');
exportCfgBtn.className = 'ghost';
exportCfgBtn.textContent = 'EXPORT JSON';
row2.append(exportCfgBtn);
panel.append(row2);

const stats = document.createElement('div');
stats.id = 'stats';
panel.append(stats);

function fitCanvas(): void {
  traceCanvas.width = W;
  traceCanvas.height = H;
  headCanvas.width = W;
  headCanvas.height = H;
  const scale = Math.min((window.innerHeight - 32) / H, (window.innerWidth - 320) / W, 1.6);
  for (const c of [traceCanvas, headCanvas]) {
    c.style.width = `${W * scale}px`;
    c.style.height = `${H * scale}px`;
  }
}

async function run(): Promise<void> {
  runBtn.disabled = true;
  rerollBtn.disabled = true;
  const text = cText.get().trim() || 'celilo';
  const font = cFont.get();

  // Wait for the face before rasterizing, else the first paint measures a
  // fallback font and the mask is the wrong shape.
  await ensureFontLoaded(font, cFontWeight.get());
  const mask = buildTextMask(text, W, H, font, cFontWeight.get());

  const pal = theme();
  const base: ImageLike = makeImage(W, H, pal.board);
  drawObstacleMask(base, mask, W, H, cTextOpacity.get() / 100, pal);
  fitCanvas();

  const t0 = performance.now();
  const result = generateFlow(W, H, {
    seed: cSeed.get(),
    streams: cStreams.get(),
    dir: cFlowDir.get() as FlowDir,
    brightPct: cBright.get() / 100,
    turbulence: (cTurbulence.get() / 100) * 0.6,
    leeFill: cLee.get() / 100,
    obstacleMask: mask,
    snap: false,
  });
  const genMs = Math.round(performance.now() - t0);
  const summary = `"${text}" · ${font} · ${result.streams.length} streams · gen ${genMs}ms`;

  animator.play(base, result.events, {
    palette: pal,
    speed: cSpeed.get(),
    junctionScale: cJunctions.get() / 100,
    onProgress: (d, tot) => {
      stats.textContent = `painting ${d}/${tot}\n${summary}`;
    },
    onDone: () => {
      runBtn.disabled = false;
      rerollBtn.disabled = false;
      stats.textContent = `done — ${summary}`;
    },
  });
}

runBtn.addEventListener('click', run);
rerollBtn.addEventListener('click', () => {
  cSeed.set((cSeed.get() + 1) % 1000);
  run();
});
exportBtn.addEventListener('click', () => {
  const a = document.createElement('a');
  a.download = `celilo-flow-${cSeed.get()}.png`;
  a.href = traceCanvas.toDataURL('image/png');
  a.click();
});

// EXPORT JSON: the current panel as a CeliloMarkOptions you paste straight into
// renderCeliloMark(el, config) — NOT a bespoke /flow format. Every knob here maps
// onto that shipped widget, so what you tune is what a site renders.
// The seed is pinned so the look is reproducible; set it to "time" to vary per load.
exportCfgBtn.addEventListener('click', () => {
  const config: CeliloMarkOptions = {
    text: cText.get().trim() || 'celilo',
    font: cFont.get(),
    fontWeight: cFontWeight.get(),
    width: W,
    height: H,
    seed: cSeed.get(),
    palette: theme(),
    streams: cStreams.get(),
    flowDir: cFlowDir.get() as FlowDir,
    geometry: 'smooth',
    clearance: CELILO_MARK_PRESET.clearance, // snap-only; inert at geometry 'smooth'
    connectAtObstacle: CELILO_MARK_PRESET.connectAtObstacle, // snap-only; inert here
    pooling: 0, // shears the outflow band sideways in smooth mode — see header
    turbulence: cTurbulence.get() / 100,
    brightPct: cBright.get() / 100,
    leeFill: cLee.get() / 100,
    junctionScale: cJunctions.get() / 100,
    obstacleOpacity: cTextOpacity.get() / 100,
    paintSpeed: cSpeed.get(),
    pulse: false,
    flicker: false,
    respectReducedMotion: true,
    pauseWhenOffscreen: true,
  };
  const json = JSON.stringify(config, null, 2);
  navigator.clipboard?.writeText(json).catch(() => {});
  // biome-ignore lint/suspicious/noConsole: demo dev tool — dumping the config is the point
  console.log(json);
  stats.textContent = `config copied to clipboard (${Object.keys(config).length} keys)\nalso logged to console`;
});

fitCanvas();
syncChrome();
animator.reset(makeImage(W, H, theme().board));
stats.textContent = 'ready — press RUN';
