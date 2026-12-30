# Meeting navigation and discovery release
Base a7781173. Local feature-branch-chain: feat/sidebar-version → feat/transcript-follow → feat/meeting-search. Forecast ~600 authored lines.
Runners: Node, TypeScript, ESLint, pytest and Ruff. Preserve the verified application tree through integration.
## Specs
S1 «puedes mejorar la UI para poner abajito en le nav la version del sistema?» — Display the web release tag below the theme toggle.
S2 «aqui en el transcript, que a medida que avanza el video, vaya haciendo scroll al lado derecho y si le doy clic a una palabra lo ponga en el minuto del video» — Follow within the panel; label estimates when only segment timing exists.
S3 «para buscar meetings rapidito sin usar la ia» — Search scoped meetings using bilingual aliases and accent folding before pagination.
S4 «super, dale haz el push, genera los PRs, haz el merge, genera el release y actualiza el servidor» — Check PRs, main, release provenance and application health.
## Tasks
- [x] T1 25322068a (75 lines) S1 inline; 2 red then green, isolated Chromium layout verified.
- [x] T2 6887def49 (161 lines) S2 inline; 2 red then green, Chromium synthetic media confirmed exact and estimated seeks.
- T3 S3 inline; Node and SQLite red then green, disposable PostgreSQL and isolated browser checked.
- T4 S4 inline delivery with independent verification for release risk; pending.
## Log
L1 super, dale haz el push, genera los PRs, haz el merge, genera el release y actualiza el servidor
L2 43 Node and 53 targeted backend checks passed, S3 simulated. Both web type checks passed; Ruff clean, ESLint four pre-existing warnings. RDD disabled. Risks: shared listing, playback synchronization, build and rollout.
L3 Use the previous row as base, beginning with main. Integrate from the last child back to the tracker. Never deploy an unverified tree.
L4 The final child contains T3 plus this handoff. Resolve its commit with `git rev-parse feat/meeting-search`. No generated files.
