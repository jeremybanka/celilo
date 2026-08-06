---
'@celilo/e2e': patch
---

Report the FIRST failing test as a suite's failure, not a downstream cascade. In a staged suite every later stage fails on purpose via `requireStage`, so picking the failure by content rather than by order named a skipped stage's symptom as the cause — a stage-0 timeout was reported as "Module 'namecheap' not found" from stage 1.
