---
---

Design only: `openspec/changes/firewall-interface-classification`. No package changes, so no release.

Proposes how celilo classifies a firewall host's network interfaces, and what may be done about one it cannot account for. Splits the overloaded word `external` into an address class (`public | private | carrier | reserved | invalid`) and an interface role (`zone | external | carrier-edge | owned | acknowledged | alien`), so that "none of the above" finally has a spelling — today it is spelled `external`, which is why two classifiers in this repo disagree and neither errors.
