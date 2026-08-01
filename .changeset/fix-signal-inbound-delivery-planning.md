---
---

Planning artifacts only — no package release.

Archives the completed `add-alerting` change into `openspec/specs/`, and adds
the `fix-signal-inbound-delivery` change covering what remains of the Signal
inbound defect (#501): inbound messages as event-bus records, collection moved
back into the long-running management process, a read-only per-module
diagnostic surface, and the last silent-discard path.

The receive-mode fix and the typed receive outcome shipped separately in
93e08a43 and are not re-released here.
