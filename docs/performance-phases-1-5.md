# Performance and reliability: local comparison

Compared with `15c035b` on Windows. The largest measured gains were filtering
large result sets in PostgreSQL and reducing mobile checkpoint writes. The GPU
download path trades some local throughput for a deadline and size limit.
These are controlled measurements, not production estimates.

## Database work

Times are median / p95 in milliseconds **per 10 service calls**, not per request.
Each comparison used 20 alternating pairs on a disposable PostgreSQL 16 instance.
The benchmark tables were derived from the models without foreign keys; the
separate backend correctness run used the actual migrations.

| Workload | Before | After | Observation |
| --- | ---: | ---: | --- |
| Count active YouTube jobs, 1 matching row | 35.38 / 43.13 | 33.57 / 40.65 | Small difference |
| Same count, 1,001 matching rows | 223.42 / 271.62 | 33.03 / 37.15 | SQL aggregation instead of materializing rows |
| Update processing substatus | 100.80 / 128.03 | 82.39 / 106.25 | 400 → 200 commits for 200 calls |
| Resolve an active MCP bearer repeatedly | 677.93 / 786.75 | 309.41 / 363.23 | 200 → 0 additional commits inside the 60 s window |

The MCP row is a separate paired run under different host load. Each version
used its own token, starting with no last-use timestamp. First use committed
once in both versions. Authorization, expiry, owner and revocation checks still
run on each call. The 60-second interval affects timestamp precision only.
No new index was needed for this experiment.

## Client and worker workloads

| Workload | Before | After | Method |
| --- | ---: | ---: | --- |
| Queue polling | 5 calls, peak 3 | 3 calls, peak 1 | 24 simulated seconds; 7 s API latency |
| Meeting detail polling | 8 calls, peak 3 | 3 calls, peak 1 | Same schedule, tested separately |
| Repeated bot dispatch | 2 POSTs, 2 jobs, 6 commits | 1 POST, 1 job, 2 commits | SQLite and a simulated worker |
| 1,000 mobile parts | 63.29 ms, 1,000 writes | 4.23 ms, 63 writes | Median of 9 pairs; simulated storage and transport |
| 1,000 table records | 5.1 ms, 1,001 rows | 0.6 ms, 51 rows | Median of 9 local Chromium renders, header included |
| Mermaid A → B → A plus a second instance | 4 renders | 3 renders | Instrumented component; real Chromium A → B → A also rendered twice |
| Configured marketing analytics | Clarity initialized on mount | Deferred until idle or fallback | Mocked loaders; no live tracking |
| 1 MiB GPU input | 3.00 ms | 8.70 ms | Median of 9 loopback pairs |
| 16 MiB GPU input | 19.15 ms | 33.42 ms | Median of 9 loopback pairs |

All 36 audio files matched their expected size and digest. A server that
withheld response headers was interrupted in 1.01 s with a 1 s test limit.
No transcription or GPU inference was benchmarked. In Chromium, 19 actual
expansions reached the last record. The mobile comparison checked equality of
all 1,001 progress values and the final completion request in every pair.

## Operational limits

- Polling waits for completion before scheduling another request. This can
  delay the next status update on a slow connection.
- GPU downloads have a 2 GiB limit, a 900 s total deadline, a 10 s connection
  and socket-read timeout, and at most three attempts. Only HTTP(S) is accepted.
- Bot deduplication is process-local at the worker. Roll out worker support for
  the optional dispatch UUID before updating the API and scheduler. Reconciliation
  queries the existing worker status endpoint; it never blindly repeats a POST.
  If a worker loses its history, verify the original job and recording before
  releasing a reserved event. Database commit and publishing to the transcription
  queue are separate operations; this is not exactly-once delivery.
- Uploads with 64 or more parts checkpoint every 16 successes. Normal failures
  and completion flush pending progress. A hard stop between checkpoints can
  require resending up to 15 parts. The persisted queue format is unchanged.
- Idle analytics can miss brief visits. The marketing package's independent type
  check requires its locked `@microsoft/clarity` dependency, unavailable locally.
- Local Qdrant now uses the cloud digest. Validate compatibility with existing
  volumes before recreating a service. No existing instance was changed.

## Repeat focused checks

Use an isolated checkout with test-only configuration. Run the database suite
with disposable PostgreSQL, Redis and MinIO as in `.github/workflows/ci.yml`.
Never point the suite at a shared database. The service microbenchmark below
uses SQLite and reports a different workload from the PostgreSQL table above.

```sh
# From the root, with dependencies installed for each project.
node --test frontend-2/tests/*.test.cjs zabt-marketing/tests/*.test.cjs
npm run lint --workspace=frontend-2 -- .
docker compose --profile "*" config --no-interpolate --quiet
(cd backend && python -m pytest --noconftest -q -s tests/unit/test_phase_one_performance.py tests/unit/test_bot_dispatch.py tests/unit/test_mcp_tokens.py)
(cd zabt-mobile && npm test -- --runInBand)
(cd zabt-gpu-worker && python -m pytest -q tests)
(cd zabt-bot-worker && python -m pytest -q tests/test_dispatch.py)
```

The tests check behavior and operation counts, not hard wall-clock thresholds.
For paired timings, hold fixtures, dependency versions and machine load as
constant as possible and alternate the baseline and candidate runs.
