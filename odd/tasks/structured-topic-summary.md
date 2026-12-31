# Recover incomplete topic summaries
Branch fix/structured-topic-summary | single-pr (~140 lines) | backend pytest
## Specs
S1 "implementa la corrección" — normalize Spanish topic summaries, retry incomplete topics once, preserve validated windows and report safe actionable errors.
S2 "haz las pruebas" — reproduce topics.1.summary and test retry, preservation and exhaustion.
S3 "genera el release" — verify published revision and rollout.
S4 "recupera la reunión 67" — resume only with durable transcript and verify status.
## Tasks
T1 S1–S2 inline (single service), independent verification for release risk 5; done fb4ca6a.
T2 S3–S4 inline delivery after authorization of remote sessions; pending.
## Log
L1 si dale, te autorizo en todo, implementa la corrección, haz las pruebas, genera el release y recupera la reunión 67
L2 Baseline 0de97dae. Local schema failure reproduced. RDD disabled. Read-only delegated recovery map: default resume preserves stored results.
L3 RED 3 failed / 31 passed on baseline, GREEN 34 passed, independent offline probe confirmed redaction and bounded retry. Ruff and diff checks passed. 70 authored code/test changes. RDD disabled/unmanaged. T2 pending remote session authorization.
