# Performance and reliability, phases 1–5
Tracker `perf/phase-one` from `15c035b`. Local runners: pytest, node --test, Jest. Delivery: ask-on-risk → feature-branch-chain; 19 local children, ~4,100 changed lines including tests. No remote delivery.
## Specs
S1 «implementa la fase 1» («Conteos SQL, heartbeat y polling»): count filtered active YouTube rows in SQL and avoid redundant processing heartbeat writes. «realiza pruebas de rendimiento antes y después de los cambios.» Compare identical isolated service workloads.
S2 «implementa la fase 1» («Conteos SQL, heartbeat y polling»): stable queue polling, prevent overlapping requests per meeting and back off on errors. «realiza pruebas de rendimiento antes y después de los cambios.» Compare identical simulated slow requests.
S3 «conseigue todas las fases» phase 2 «Descargas GPU e idempotencia de bots»: bound audio downloads in both GPU entrypoints, clean partial downloads, measure a controlled failure and normal path.
S4 «conseigue todas las fases» phase 2 «Descargas GPU e idempotencia de bots»: deduplicate dispatch by job, persist event and job transitions together, handle uncertain delivery without duplicate execution. Compare duplicate dispatch and simulated failures.
S5 «conseigue todas las fases» phase 3 «Autenticación MCP y uploads móviles»: reduce MCPToken.resolve timestamp writes, not authorization checks. Compare repeat use, expiry and revocation.
S6 «conseigue todas las fases» phase 3 «Autenticación MCP y uploads móviles»: optimize multipart lookup, sorting and checkpoints, with retry/resume. Compare identical local uploads.
S7 «conseigue todas las fases» phase 4 «Renderizado, caché y carga inicial»: bound initial rendering for large structured responses while preserving access to all data. Compare large synthetic output.
S8 «conseigue todas las fases» phase 4 «Renderizado, caché y carga inicial»: bounded reuse of Mermaid render work, defer optional marketing analytics. Check repeated renders and initial loading.
S9 «conseigue todas las fases» phase 5 «CI/CD y reproducibilidad»: pin local Qdrant consistently with cloud and ensure frontend lint failures surface. Verify pinned configuration and failure propagation; these checks are not latency optimizations.
## Tasks
- [x] T1 S1 delegated, independent backend unit with benchmarks, proof: RED 3, GREEN 50 including service coverage. Commits: de4a71ec5.
- [x] T2 S2 delegated, independent frontend unit with benchmarks, proof: RED 4, GREEN 7 focused and 15 suite, tsc OK. Commits: ad94e0a6f, 4e38a4c71.
- [x] T3 S3 delegated, independent GPU worker and tests, proof: RED process overhead, GREEN 21 GPU-runtime tests + uv lock check. Commits: 5f37542c3, c823c25cf.
- [x] T4 S4 delegated, independent dispatch and worker tests, proof: 18 backend + 2 worker passed with callback rollback and lookup UUID. Commits: cd6fed438, 919fb44a0, 634c20960, 7badf7595.
- [x] T5 S5 delegated, independent bearer service and tests, proof: RED 2, GREEN 23 with local origins. Commits: a7572584c.
- [x] T6 S6 delegated, independent mobile queue and tests, proof: 57 Jest plus tsc and 9 paired comparisons. Commits: 58f0cf801.
- [x] T7 S7 delegated, independent output rendering and tests, proof: RED 3, GREEN 6 SSR and interaction tests. Commits: ad94e0a6f, 9a5e69581.
- [x] T8 S8 delegated, independent diagram and analytics tests, proof: 7 focused, Chromium Mermaid passed, analytics mocked, marketing types blocked by missing local @microsoft/clarity. Commits: 280de7caf, be570efe9.
- [x] T9 S9 inline, CI, lint dependency resolution, and Compose checks, proof: ruff, Compose, 38 Node tests, web tsc, ESLint 0 errors 4 warnings, probe exit 1, npm ci offline dry run. Commits: e9387fe7b, 12223fab0.
- [x] T9a S9 delegated, existing dashboard and template loading lint errors in independent UI files, proof: RED 8 lint errors, GREEN scoped lint + 2 loading tests. Commits: 566b46f9c.
- [x] T9b S9 delegated, meeting, upload and polling lint errors plus typed structured presentation, proof: RED 28 lint errors, GREEN scoped lint + tsc + 16 tests. Commits: 566b46f9c.
- [x] T2b S2 delegated, detail-page polling found during lint, proof: slow detail requests 8 to 3, peak 3 to 1, 13 checks + tsc. Commits: 31ecb9974.
## Log
L1 Porfa, implementa la fase 1 y realiza pruebas de rendimiento antes y después de los cambios.
L2 Parallel disjoint units with test harnesses. RDD disabled globally. No production or remote operations.
L3 2026-12-29 «si dale, te autorizo en todo, conseigue todas las fases»
L4 Authorized worker gpt-6.1-terra and verifier gpt-6.1-sol. Extended original five phases; compare local baselines before editing the corresponding paths. Jest for mobile. Rollback by independent work unit, no push or deployment.
L5 Baseline frontend lint: exit 2, minimatch cannot invoke brace-expansion; existing CI masks it. Check compatibility before enforcing.
L6 S1 SQLite, 7 batches of 20 with 1001 matching rows: counts 324.922 to 6.767 ms median per batch, status 17.178 to 10.934 ms, 280 to 140 commits per 140 calls. S2 simulated 24 s at 7 s latency: 5 to 3 requests, peak 3 to 1. S3 partial: 1 MiB truncation and timeout harness, need full deadline on stalled headers. Risk high: concurrency; native assessment refused undeclared untracked inventory, RDD off. Independent checks and commit boundaries pending.
L7 S3 interrupted stalled headers and cancellation with a killable downloader. Single 1 MiB normal 47 to 187 ms, overhead, not a speedup; truncated helper leftover 1 MiB to 0, both original entrypoints already had finally cleanup. S4 duplicate workload 2 POSTs/2 jobs/6 commits to 1/1/2; worker launches 2 to 1 within one process. S5 700 resolves 700 to 1 commits, median per 100 61.648 to 26.918 ms, last use approximate 60 s. Combined backend 87 passed after setting dummy MINIO_WEBHOOK_SECRET, 7 polling, 2 bot, 20 GPU passed. Risk high, independent check required.
L8 Mobile mock 1000 parts 55.49 to 7.30 ms one run; checkpoints every 16 large-upload parts (up to 15 replayed after abrupt stop). 1000 data rows 1001 to 51 initial tr elements; Mermaid A/B/A and second instance 4 to 3 renders; configured marketing analytics 1 to 0 initial Clarity imports before idle. No browser speed claim.
L9 Resolving minimatch@3 with its compatible locked brace-expansion@1 left 75 lint errors across 17 files, including 35 CJS require statements. Treat tests as CommonJS, retain TS rules for application code, resolve remaining 40 errors before sign-off. T9a/T9b split to disjoint UI units. No deployment.
L10 CI now runs Node tests and propagates ESLint failures; 33 frontend/marketing tests and tsc passed. Existing detail page also overlaps interval requests, so apply S2 there. Prioritize scheduled launches over bounded reconciliation. Optimize isolated downloader startup with standard-library-only interpreter.
L11 Local PostgreSQL 16, 20 alternating pairs × 10 service calls with cloned tables (FKs omitted). Median/p95 ms per 10 for 1 match 35.382/43.126 to 33.570/40.647; 1001 matches 223.423/271.621 to 33.029/37.149; status 100.795/128.025 to 82.387/106.245, commits 400 to 200. Independent MCP rerun separate fresh tokens: each first use committed once, 200 subsequent commits to 0, 677.934/786.749 to 309.410/363.225 ms per 10 (slower host, compare only within pair). Disposable DB cleanup verified. No production timing.
L12 Browser: 9 local synthetic ReactDOM renders in headless Chromium 5.1 to 0.6 ms median for 1000 records, 19 clicks expose final row; cards, lists, columns, stale consent result and local Mermaid A/B/A also checked. CI first run 535 + 9 setup errors (test db fixture shadowed shared db); renamed to dispatch_db; scratch 544 and 33 isolated passed. S4 removed numeric lookup API; preallocate UUID4 and use GET /jobs/{id}. Claimed terminal transition, meeting insert and link in one DB transaction; insert fault rolls back. No cross-replica guarantee. S3 process startup 210–278 ms was excessive. Replaced it with cancellable aiohttp and yarl already locked in GPU dependencies, using existing versions; no model or service changes.
L13 Worktree candidate: S3 loopback 9 pairs per size 1 MiB 3.00 to 8.70 ms, 16 MiB 19.15 to 33.42 ms, 36 intact downloads. 1 s header deadline returned 1010 ms, DNS cancellation 47 ms, 21 tests passed. S6 9 pairs 63.288 to 4.228 ms, 1000 to 63 writes, identical progress/completion. Migrations and backend 545 + 33 isolated summary + 50 service tests passed in temporary PostgreSQL 16, Redis and MinIO lab; cleanup verified. Marketing types blocked by absent @microsoft/clarity 1.0.2; analytics mocks passed. Independent verification pending. Authored ~3980 lines including tests, no commit or remote action yet.
L14 Independent verification found no candidate-caused blocker across S1–S9. Preserved its callback replay probe in test_bot_dispatch; focused 18 backend/2 worker passed again. Validation: 545 backend unit, 33 summary, 50 services, 38 web/marketing, 57 mobile, 21 GPU, 2 bot tests. ESLint probe failed as expected, 0 errors / 4 existing warnings on application. See docs/performance-phases-1-5.md. Native assessment high with untracked scope selected; RDD globally disabled, no review or receipt. About 4084 changed lines, including tests. All implementation local on perf/phase-one, commit boundaries pending required delivery decision (stacked-to-main or feature-branch-chain); no push, release or deployment. Cleanup of two extra scratch directories was blocked; Docker lab resources removed.
L15 2026-12-30 «feature-branch-chain»
L16 Keep the tracker separate from the completed tip. Each child targets the previous branch, starting with the tracker; no push, PR, merge or deployment. Stage only the verified files, including compatibility checks before queue and rendering changes. Split the downloader from its entrypoints and the bot worker from claim, callback and reconciliation. Verify every parent diff against 400 lines and compare the final Git blobs with the original tested snapshot, excluding this evolving log.
L17 Local delivery evidence: each slice below is one commit, with the preceding row as base and the next as follow-up. The first row starts at main (15c035b). Rows show additions + deletions including lockfiles. Each diff was checked for unrelated paths, whitespace and the 400-line budget. RDD disabled/unmanaged for all slices; no receipt. No remote CI, pull request or deployment.

### Local chain

Read top to bottom: main → tracker (00) → 01 → … → 19. Review against the immediate parent, not main. Hold the tracker until the entire chain is reviewed. To omit a unit, hold its dependent children as well.

| # | Local branch | Commit | + / − | Scope | Focused evidence |
| --- | --- | --- | ---: | --- | --- |
| 00 | `perf/phase-one` | `f3edbf36d` | 42 / 0 | Tracker | Task document and mirror read back |
| 01 | `perf/01-meeting-sql` | `de4a71ec5` | 162 / 11 | T1 | 50 meeting tests; S3 client simulated |
| 02 | `test/02-ui-baselines` | `ad94e0a6f` | 293 / 0 | T2, T7 | 2 compatibility tests on unchanged UI |
| 03 | `perf/03-queue-polling` | `4e38a4c71` | 237 / 68 | T2 | 8 queue tests |
| 04 | `perf/04-detail-polling` | `31ecb9974` | 251 / 56 | T2b | 5 detail poller tests |
| 05 | `feat/05-audio-limits` | `5f37542c3` | 378 / 0 | T3 | 19 GPU tests, lock checked offline |
| 06 | `fix/06-gpu-downloads` | `c823c25cf` | 58 / 4 | T3 | 21 GPU tests, both entrypoints |
| 07 | `fix/07-worker-dedupe` | `cd6fed438` | 106 / 12 | T4 | 2 worker dispatch tests |
| 08 | `fix/08-dispatch-claim` | `919fb44a0` | 263 / 85 | T4 | 10 backend tests; Ruff |
| 09 | `fix/09-callback-atomicity` | `634c20960` | 160 / 80 | T4 | 14 backend tests; Ruff |
| 10 | `fix/10-dispatch-recovery` | `7badf7595` | 289 / 6 | T4 | 18 backend tests; Ruff |
| 11 | `perf/11-mcp-usage` | `a7572584c` | 114 / 5 | T5 | 11 MCP token tests |
| 12 | `perf/12-upload-checkpoints` | `58f0cf801` | 176 / 51 | T6 | 22 upload tests; 4 mobile blobs matched |
| 13 | `perf/13-structured-output` | `9a5e69581` | 271 / 96 | T7 | 8 structured output tests |
| 14 | `perf/14-mermaid-cache` | `280de7caf` | 147 / 2 | T8 | 3 diagram tests |
| 15 | `perf/15-defer-analytics` | `be570efe9` | 165 / 4 | T8 | 4 analytics tests with mocks |
| 16 | `fix/16-dashboard-hooks` | `566b46f9c` | 215 / 147 | T9a, T9b | 2 template tests; lint and web types on combined result |
| 17 | `build/17-pin-qdrant` | `e9387fe7b` | 9 / 1 | T9 | 13 Compose tests, config validated without interpolation |
| 18 | `ci/18-frontend-checks` | `12223fab0` | 34 / 4 | T9 | 38 Node tests, tsc, ESLint exit 0 with 4 warnings |
| 19 | `docs/19-performance-results` | tip¹ | 138 / 12 | Results | Report and tree readback; no runtime changes |

¹ This row describes the commit containing this ledger. Resolve its ID with `git rev-parse docs/19-performance-results`. See [paired measurements and limits](../../docs/performance-phases-1-5.md).

L18 The tests above are per-slice checks, not additional unique tests. Intermediate snapshots came from Git trees, not from overlaying the final worktree. For mobile, the four changed blobs were compared before running `jest --runInBand --no-cache __tests__/upload`. Node checks used `node --test` with the corresponding component tests. The full stage mapping fixture includes `zabt-mobile/lib/stage-utils.ts`; an incomplete archive failed before the corrected 38/38 run.

L19 Python checks ran with `python -m pytest -p no:cacheprovider --noconftest -q` or equivalent against each unit in isolation. The first standalone meeting test import tried an unavailable local bucket; the rerun used a fake S3 client, not a storage integration test. The 05/06 runs used the GPU Python 3.12 environment with Torch and isolated pytest dependencies. The test-only connection guard allowed Windows asyncio's own socketpair and the GPU tests' loopback servers. One interrupted scratch directory could not be removed; subsequent temporary test fixtures were cleaned.

L20 Across the tracker and children: 4152 lines including lockfiles, 4123 excluding the two generated lockfiles, largest slice 378. Net change against the base: 4124 lines across 53 paths. All 52 non-ledger files match the tested snapshot. Before publication, install the locked marketing dependency and run its type check. Remote publication, CI, approval and deployment are outside this local chain.

Risk: items 1, 2, 3, 4 and 5 (stored state, token handling, worker protocol, concurrent polling/dispatch, dependencies and CI). Review the worker before the backend, and keep the tracker out of main until all children are integrated.

L21 2026-12-30 «dale, instala la dependencia que falta, realiza las pruebas y si todo está bien haz push y genera los PRs»; «si dale, te autorizo en todo, instala la dependencia, haz las pruebas y genera los PRs sin merge»
L22 Publication follow-up on branch 19 after e13ddf6a1: installed the locked Clarity 1.0.2 locally with verified integrity; marketing TypeScript went from TS2307 to exit 0. Frontend types passed. Added SPDX identifiers only to the six new CommonJS test files. Node 38/38, lint zero errors and four warnings. Earlier counts above describe the original review snapshots, before this follow-up. No merge authorized.
