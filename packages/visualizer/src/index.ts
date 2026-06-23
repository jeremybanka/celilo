// @celilo/visualizer — public library surface.
//
// Phase 1: the DOM-free generator/render library (core + gen + sim + render).
// Phase 2 will add the embeddable browser widget (`renderCeliloMark`) — that
// entrypoint is the only DOM-aware export and will live alongside these.

// core — geometry primitives, palettes, seeded RNG, image buffers
export * from './core/types';
export * from './core/image';
export * from './core/rng';

// gen — the generators (flow is the celilo-mode generator; board/nets/components
// back the routed-board mode; events builds the paint timeline)
export * from './gen/flow';
export * from './gen/board';
export * from './gen/events';
export * from './gen/nets';
export * from './gen/components';
export * from './gen/diagram';
export * from './gen/icon-board';

// sim — the TRON light-cycle simulation
export * from './sim/lightcycle';
export * from './sim/runner';

// render — pure drawing onto ImageLike buffers (no DOM)
export * from './render/raster';

// widget — the DOM-aware embeddable mark (renderCeliloMark + preset). DOM
// globals are only touched at call time, so importing this in Node is safe;
// it just won't run without a document.
export * from './widget';
