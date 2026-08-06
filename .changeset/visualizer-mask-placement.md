---
"@celilo/visualizer": minor
---

Wordmark placement and sparse pulses. `textInsetX` left-aligns the text mask
at a given x instead of centering (with `textFitWidth` to override the width
the word shrinks to fit), and `pulse.laneFraction` gates what fraction of
lanes carry pulses at all — the density knob bottoms out at one pulse per
lane, so sparse looks were impossible. All three are optional and default to
current behavior. First consumer: dj-incarnadine.org, which ships them as a
bun patch until this lands.
