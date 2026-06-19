// app.ts — wire the control panel, board loading, the deterministic race, and
// the live animated painter together. This is the only DOM-aware layer.

import { cloneImage, type ImageLike, makeImage } from '../src/core/image';
import { DARK_PALETTE, LIGHT_PALETTE, type Palette } from '../src/core/types';
import { generateBoard } from '../src/gen/board';
import { traceToEvents } from '../src/gen/events';
import { createFlowEngine, type FlowDir, generateFlow } from '../src/gen/flow';
import { drawComponent, drawGroundFill, drawObstacleMask, drawRock } from '../src/render/raster';
import type { SimEvent } from '../src/sim/lightcycle';
import { runRace } from '../src/sim/runner';
import { Animator } from '../src/widget/animator';
import type { CeliloMarkOptions } from '../src/widget/preset';
import { buildTextMask } from '../src/widget/text-mask';
import { colorInput, select, slider, textInput, toggle } from './controls';

const DEFAULT_BOARD = '/reference-images/board_environment.png';

// --- DOM scaffold ---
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

// --- controls ---
panel.innerHTML = '';
const title = document.createElement('h1');
title.textContent = 'PCB SCULPTOR';
const sub = document.createElement('p');
sub.className = 'sub';
sub.textContent = 'procedural circuit board';
panel.append(title, sub);

const cGen = select('generator', ['flow', 'celilo', 'routed', 'tron'], 'celilo');
const cSeed = slider('seed', 0, 999, 1, 13);
const cBright = slider('bright/thick %', 0, 50, 1, 10, (v) => `${v}%`);
const cSpeed = slider('paint speed', 1, 24, 1, 1, (v) => `${v}x`);
const cPulse = toggle('live pulse', true);
const cPulseGlow = slider('pulse glow', 0, 100, 1, 33, (v) => `${v}%`);
const cPulseSpeed = slider('pulse speed', 0, 2, 0.01, 0.15, (v) => v.toFixed(2));
const cPulseDensity = slider('pulse density', 0, 100, 1, 20, (v) => `${v}%`);
const cPulseColor = colorInput('pulse color', '#ffffff');
const cFlicker = toggle('neon flicker', true);
const cFlickerAmt = slider('flicker amount', 0, 100, 1, 75, (v) => `${v}%`);
const cFlickerSpeed = slider('flicker speed', 0.1, 3, 0.1, 0.3, (v) => v.toFixed(1));
const cLight = toggle('light mode', false);
const cBlank = toggle('no background image', true);

const theme = (): Palette => (cLight.get() ? LIGHT_PALETTE : DARK_PALETTE);
// flow (water) knobs
const cStreams = slider('streams', 8, 500, 1, 250);
const cRocks = slider('rocks', 0, 28, 1, 9);
const cRockOpacity = slider('obstacle opacity', 0, 100, 1, 0, (v) => `${v}%`);
const cFlowDir = select('flow', ['diagonal', 'falls', 'river'], 'diagonal');
const cGeom = select('trace geometry', ['45/90', 'smooth'], '45/90');
const cClear = slider('clearance', 0, 12, 1, 1);
const cConnect = slider('connect at rocks %', 0, 100, 1, 100, (v) => `${v}%`);
const cTurbulence = slider('turbulence', 0, 100, 1, 0, (v) => `${v}%`);
const cPooling = slider('pooling (falls/river)', 0, 100, 1, 0, (v) => `${v}%`);
const cInfinite = toggle('infinite (until Stop)', false);
// celilo (text obstacle) knobs
const cText = textInput('text (widescreen)', 'celilo');
const cFont = textInput('font', 'Theia');
const cFontWeight = slider('font weight', 100, 900, 100, 400);
// routed-board knobs
const cComponents = slider('components', 2, 40, 1, 16);
const cTurb = slider('turbulence', 0, 1, 0.05, 0.15, (v) => v.toFixed(2));
const cGround = toggle('ground fill (hatch)', true);
// tron knobs
const cN = slider('riders', 1, 24, 1, 10);
const cRespawn = slider('respawns (extra riders)', 0, 160, 1, 50);
const cStart = select(
  'start from',
  ['left', 'right', 'top', 'bottom', 'upper_left', 'edges'],
  'left',
);

const flowCtls = [
  cStreams,
  cRocks,
  cRockOpacity,
  cFlowDir,
  cGeom,
  cClear,
  cConnect,
  cTurbulence,
  cPooling,
  cInfinite,
];
const celiloCtls = [
  cText,
  cFont,
  cFontWeight,
  cStreams,
  cRockOpacity,
  cFlowDir,
  cGeom,
  cClear,
  cConnect,
  cTurbulence,
  cPooling,
  cInfinite,
];
const routedCtls = [cComponents, cTurb, cGround];
const tronCtls = [cN, cRespawn, cStart];
const everyCtl = [
  cBlank,
  cText,
  cFont,
  cFontWeight,
  cStreams,
  cRocks,
  cRockOpacity,
  cFlowDir,
  cGeom,
  cClear,
  cConnect,
  cTurbulence,
  cPooling,
  cInfinite,
  cComponents,
  cTurb,
  cGround,
  cN,
  cRespawn,
  cStart,
];
for (const c of [
  cGen,
  cSeed,
  cBright,
  cSpeed,
  cPulse,
  cPulseGlow,
  cPulseSpeed,
  cPulseDensity,
  cPulseColor,
  cFlicker,
  cFlickerAmt,
  cFlickerSpeed,
  cLight,
  ...everyCtl,
])
  panel.append(c.el);

// light mode: swap the page CSS theme + a sensible pulse-accent default.
cLight.el.querySelector('input')!.addEventListener('change', () => {
  const on = cLight.get();
  document.body.classList.toggle('light', on);
  cPulseColor.set(on ? '#0a3a52' : '#ffffff');
});

function syncMode(): void {
  const g = cGen.get();
  const active =
    g === 'flow' ? flowCtls : g === 'celilo' ? celiloCtls : g === 'routed' ? routedCtls : tronCtls;
  for (const c of everyCtl) c.el.style.display = active.includes(c) ? '' : 'none';
  // "no background" applies to every mode except celilo (its own widescreen board)
  if (g !== 'celilo') cBlank.el.style.display = '';
}
cGen.el.querySelector('select')!.addEventListener('change', syncMode);
syncMode();

const row = document.createElement('div');
row.className = 'row';
const runBtn = document.createElement('button');
runBtn.textContent = 'RUN';
const stopBtn = document.createElement('button');
stopBtn.className = 'ghost';
stopBtn.textContent = 'STOP';
stopBtn.disabled = true;
const rerollBtn = document.createElement('button');
rerollBtn.className = 'ghost';
rerollBtn.textContent = 'REROLL';
row.append(runBtn, stopBtn, rerollBtn);
panel.append(row);

const row2 = document.createElement('div');
row2.className = 'row';
const exportBtn = document.createElement('button');
exportBtn.className = 'ghost';
exportBtn.textContent = 'EXPORT PNG';
const loadLabel = document.createElement('button');
loadLabel.className = 'ghost';
loadLabel.textContent = 'LOAD BOARD';
const exportCfgBtn = document.createElement('button');
exportCfgBtn.className = 'ghost';
exportCfgBtn.textContent = 'EXPORT CONFIG';
const fileInput = document.createElement('input');
fileInput.type = 'file';
fileInput.accept = 'image/png,image/jpeg';
fileInput.style.display = 'none';
loadLabel.addEventListener('click', () => fileInput.click());
row2.append(exportBtn, loadLabel, exportCfgBtn);
panel.append(row2, fileInput);

const stats = document.createElement('div');
stats.id = 'stats';
panel.append(stats);

// --- board state ---
let board: ImageLike = makeImage(512, 512, DARK_PALETTE.board);

function fitCanvas(img: ImageLike): void {
  traceCanvas.width = img.width;
  traceCanvas.height = img.height;
  headCanvas.width = img.width;
  headCanvas.height = img.height;
  const maxH = Math.min(window.innerHeight - 32, 760);
  const scale = Math.min(maxH / img.height, (window.innerWidth - 320) / img.width, 1.6);
  for (const c of [traceCanvas, headCanvas]) {
    c.style.width = `${img.width * scale}px`;
    c.style.height = `${img.height * scale}px`;
  }
}

function imageDataToImageLike(id: ImageData): ImageLike {
  return { data: new Uint8ClampedArray(id.data), width: id.width, height: id.height };
}

async function loadBoardFromURL(url: string): Promise<void> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error(`failed to load ${url}`));
    img.src = url;
  });
  const off = document.createElement('canvas');
  off.width = img.naturalWidth;
  off.height = img.naturalHeight;
  const octx = off.getContext('2d')!;
  octx.drawImage(img, 0, 0);
  board = imageDataToImageLike(octx.getImageData(0, 0, off.width, off.height));
  fitCanvas(board);
  animator.reset(board);
}

fileInput.addEventListener('change', async () => {
  const f = fileInput.files?.[0];
  if (!f) return;
  await loadBoardFromURL(URL.createObjectURL(f));
});

// --- run ---
function setBusy(on: boolean): void {
  runBtn.disabled = on;
  rerollBtn.disabled = on;
  stopBtn.disabled = !on;
}

// after a finite paint, keep the board alive with pulses + neon flicker.
function startPulse(base: ImageLike, polys: Array<{ pts: [number, number][]; w: number }>): void {
  // getters are read live each frame, so the knobs reshape the running effect.
  // the loop runs if pulse OR flicker is on; each toggle gates its own getter.
  if ((cPulse.get() || cFlicker.get()) && polys.length)
    animator.pulse(base, polys, {
      palette: theme(),
      speed: () => cPulseSpeed.get(),
      intensity: () => (cPulse.get() ? cPulseGlow.get() / 100 : 0),
      density: () => cPulseDensity.get() / 100,
      color: () => cPulseColor.get(),
      flicker: () => (cFlicker.get() ? cFlickerAmt.get() / 100 : 0),
      flickerSpeed: () => cFlickerSpeed.get(),
    });
}

function flowOpts() {
  return {
    seed: cSeed.get(),
    rocks: cRocks.get(),
    dir: cFlowDir.get() as FlowDir,
    brightPct: cBright.get() / 100,
    snap: cGeom.get() === '45/90',
    clearance: cClear.get(),
    terminateP: cConnect.get() / 100,
    pooling: cPooling.get() / 100,
    turbulence: (cTurbulence.get() / 100) * 0.6,
  };
}

const CELILO_W = 1024;
const CELILO_H = 360;

function run(): void {
  setBusy(true);
  const gen = cGen.get();
  const blank = cBlank.get();
  const isText = gen === 'celilo';
  const W = isText ? CELILO_W : board.width;
  const H = isText ? CELILO_H : board.height;
  const pal = theme();
  // celilo has its own widescreen board; otherwise honour "no background".
  const renderBase: ImageLike = isText || blank ? makeImage(W, H, pal.board) : cloneImage(board);
  fitCanvas(renderBase);
  const op = cRockOpacity.get() / 100;

  // flow + celilo are both the flow generator (celilo just uses a letter obstacle).
  if (gen === 'flow' || isText) {
    const mask = isText
      ? buildTextMask(
          cText.get().trim() || 'celilo',
          W,
          H,
          cFont.get().trim() || 'sans-serif',
          cFontWeight.get(),
        )
      : undefined;
    const engOpts = { ...flowOpts(), obstacleMask: mask };
    const label = isText ? `"${cText.get().trim() || 'celilo'}"` : '';
    const drawObstacles = (b: ImageLike, rocks: { c: [number, number]; r: number }[]): void => {
      if (mask) drawObstacleMask(b, mask, W, H, op, pal);
      else for (const rk of rocks) drawRock(b, rk.c[0], rk.c[1], rk.r, op, pal);
    };

    if (cInfinite.get()) {
      const eng = createFlowEngine(W, H, engOpts);
      drawObstacles(renderBase, eng.rocks);
      let id = 0;
      animator.playLive(
        renderBase,
        {
          palette: pal,
          speed: cSpeed.get(),
          showJunctions: true,
          onProgress: (made) => {
            stats.textContent = `infinite — ${made} streams ${label}\npress STOP`;
          },
        },
        () => {
          const out: SimEvent[][] = [];
          for (let i = 0; i < 2; i++) {
            const st = eng.stream();
            if (st) out.push(traceToEvents(st.pts, st.w, id++, 0));
          }
          return out;
        },
      );
      return;
    }

    const t0 = performance.now();
    const result = generateFlow(W, H, { ...engOpts, streams: cStreams.get() });
    drawObstacles(renderBase, result.rocks);
    const genMs = Math.round(performance.now() - t0);
    const summary = isText
      ? `${label} · ${result.streams.length} streams`
      : `${result.streams.length} streams · ${result.rocks.length} rocks`;
    animator.play(renderBase, result.events, {
      palette: pal,
      speed: cSpeed.get(),
      showJunctions: true,
      onProgress: (d, tot) => {
        stats.textContent = `painting ${d}/${tot}\n${summary}\ngen ${genMs}ms`;
      },
      onDone: () => {
        setBusy(false);
        stats.textContent = `done — ${summary}\ngen ${genMs}ms`;
        startPulse(renderBase, result.streams);
      },
    });
    return;
  }

  const t0 = performance.now();
  let events;
  let summary: string;
  let polys: Array<{ pts: [number, number][]; w: number }> = [];
  if (gen === 'routed') {
    const result = generateBoard(
      W,
      H,
      {
        seed: cSeed.get(),
        components: cComponents.get(),
        turbulence: cTurb.get(),
        brightPct: cBright.get() / 100,
        keepExisting: !blank,
      },
      blank ? undefined : board,
      pal,
    );
    if (cGround.get()) drawGroundFill(renderBase, result.blocked, W, H, pal);
    for (const c of result.components) drawComponent(renderBase, c.body, c.pins, pal);
    events = result.events;
    polys = result.traces;
    summary = `${result.components.length} comps · ${result.traces.length}/${result.attempted} nets · ${result.buses} bus`;
  } else {
    const result = runRace(
      renderBase,
      {
        n: cN.get(),
        seed: cSeed.get(),
        respawns: cRespawn.get(),
        brightPct: cBright.get() / 100,
        startMode: cStart.get(),
        maxSteps: 1200,
        keepExisting: !blank,
      },
      pal,
    );
    events = result.race.events;
    polys = result.race.cycles
      .filter((c) => c.corners.length >= 2)
      .map((c) => ({ pts: c.corners, w: c.traceW }));
    summary = `${result.cycles} riders, ${result.junctions + result.impacts} junctions`;
  }
  const genMs = Math.round(performance.now() - t0);

  animator.play(renderBase, events, {
    palette: pal,
    speed: cSpeed.get(),
    showJunctions: true,
    onProgress: (done, total) => {
      stats.textContent = `painting ${done}/${total}\n${summary}\ngen ${genMs}ms`;
    },
    onDone: () => {
      setBusy(false);
      stats.textContent = `done — ${summary}\ngen ${genMs}ms`;
      startPulse(renderBase, polys);
    },
  });
}

runBtn.addEventListener('click', run);
stopBtn.addEventListener('click', () => {
  animator.stop();
  setBusy(false);
  stats.textContent = 'stopped';
});
rerollBtn.addEventListener('click', () => {
  cSeed.set((cSeed.get() + 1) % 1000);
  run();
});
exportBtn.addEventListener('click', () => {
  // flatten heads layer (empty when idle) onto the trace layer for export
  const a = document.createElement('a');
  a.download = `celilo-mark-${cSeed.get()}.png`;
  a.href = traceCanvas.toDataURL('image/png');
  a.click();
});

// EXPORT CONFIG (D1): serialize the current celilo-mode knobs into the exact
// CeliloMarkOptions JSON you paste into renderCeliloMark(el, options). The
// current seed is baked in so the exported look is reproducible; delete the
// `seed` line (or set "time"/"random") to vary it per load.
exportCfgBtn.addEventListener('click', () => {
  const config: Partial<CeliloMarkOptions> = {
    text: cText.get().trim() || 'celilo',
    font: cFont.get().trim() || 'Theia',
    fontWeight: cFontWeight.get(),
    width: CELILO_W,
    height: CELILO_H,
    seed: cSeed.get(),
    streams: cStreams.get(),
    flowDir: cFlowDir.get() as FlowDir,
    geometry: cGeom.get() as '45/90' | 'smooth',
    clearance: cClear.get(),
    connectAtObstacle: cConnect.get() / 100,
    pooling: cPooling.get() / 100,
    turbulence: cTurbulence.get() / 100,
    brightPct: cBright.get() / 100,
    obstacleOpacity: cRockOpacity.get() / 100,
    paintSpeed: cSpeed.get(),
    pulse: cPulse.get()
      ? {
          intensity: cPulseGlow.get() / 100,
          density: cPulseDensity.get() / 100,
          color: cPulseColor.get(),
          speed: cPulseSpeed.get(),
        }
      : false,
    flicker: cFlicker.get()
      ? { amount: cFlickerAmt.get() / 100, speed: cFlickerSpeed.get() }
      : false,
  };
  const json = JSON.stringify(config, null, 2);
  navigator.clipboard?.writeText(json).catch(() => {});
  // biome-ignore lint/suspicious/noConsole: demo dev tool — config dump is the point
  console.log(json);
  stats.textContent = `config copied to clipboard (${Object.keys(config).length} keys)\nalso logged to console`;
});

// --- boot ---
loadBoardFromURL(DEFAULT_BOARD)
  .catch(() => {
    board = makeImage(512, 512, DARK_PALETTE.board);
    fitCanvas(board);
    animator.reset(board);
    stats.textContent = 'default board missing — using blank board';
  })
  .finally(() => {
    stats.textContent = (stats.textContent ? stats.textContent + '\n' : '') + 'ready — press RUN';
  });
