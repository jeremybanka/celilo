---
"@celilo/visualizer": minor
---

Make the mark's steady-state pulse affordable on a large canvas.

The glow was a per-pulse `shadowBlur` — one blur pass for every travelling
dot, which on a viewport-wide mark is ~850 blurs a frame and dominated the
loop. It is now two concentric alpha-stepped rings, each filled as a single
batched path. `pointAt` also binary-searches the cumulative-length array
instead of walking it; a smooth stream carries hundreds of points and that
scan ran per pulse per frame.

Note a batched path with a shadow is NOT the shortcut it looks like: the
shadow's bounding box then spans the whole canvas and measures worse than
the per-dot version.

Visual note: a ring has a hard outer edge where a shadow tapered off. The
halo is kept wide and faint so the step lands near 10% alpha, but the glow
is very slightly crisper than before.
