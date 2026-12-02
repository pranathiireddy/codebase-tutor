# Plupus (`codebase-tutor`) — Application State & Change Log

**Branch:** `architecture-and-perf-upgrade` (branched from `impeccable-ui-polish`)  
**Last Verified:** `npm run lint` (0 TS errors), `npm test` (`2 passed files, 40 passed tests`), `npm run build` (`2.43s`)

---

## 1. Current Architecture Overview

Plupus is a grounded repository exploration tutor powered by a TypeScript Express + SQLite backend (`server/`) and a code-split React 19 + Vite frontend (`src/`).

### Backend (`server/`)
- **Ingestion & Streaming Download (`server/github.ts`):** Validates GitHub URLs/shorthands (`parseGitHubUrl`), fetches repo metadata & commit SHAs via GitHub API, and streams tar.gz downloads through Node `zlib.createGunzip()` (`gunzipResponseStream`) while enforcing `MAX_ARCHIVE_BYTES` and `MAX_DECOMPRESSED_BYTES` chunk-by-chunk without buffering whole compressed archives into gzip sync calls. Strips sensitive `.env` secrets on ingest.
- **Worker-Thread Analysis Pipeline (`server/analysisWorker.ts`):** Executes CPU-heavy static analysis, knowledge graph generation, async ELK diagram layout, and walkthrough creation inside Node `worker_threads` (`runAnalysisPipelineInWorker`), with safe in-process async fallback (`workerFallbacks` counter exposed in `/api/health`).
- **Multi-Language Static Analysis & $O(1)$ Trace Index (`server/analyzer.ts`):**
  - JS/TS/JSX/TSX parsed via `@babel/parser` (`parseTsOrJsFile`) extracting imports, re-exports (`export {..} from`, `export * from`), dynamic `import()`, `require()`, `module.exports`/`exports.*`, classes/methods/fields/`extends`/`implements`, functions/arrows/JSX components, Express routes, and AST call/JSX usage sites.
  - `tsconfig.json` / `jsconfig.json` path alias resolution (`parseTsConfigAliases`, `resolveImportPath`, e.g., `@/*`).
  - Structural brace-language extraction (`parseBraceLanguageFile`) for Go, Rust, Java, C, and C++, alongside Python, Shell, GitHub Actions YAML, and Docker/Compose parsers.
  - Pre-builds `analysis.traceIndex` (`buildTraceIndex`, `Record<string, TraceMatch[]>`) for $O(1)$ `/api/repositories/:id/trace` lookups.
- **Knowledge Graph & ELK DAG Diagrams (`server/graph.ts`, `server/diagrams.ts`):** Builds typed file/symbol/module/API/infra graph edges (`imports`, `calls`, `inherits`, `implements`, `depends_on`), computes non-overlapping layered DAG layouts via `elkjs/lib/elk.bundled.js` (`applyElkLayout`, `generateAllDiagramsAsync`), and supports on-demand module internals expansion (`buildModuleDrilldownDiagram`).
- **Bounded Repository Store & SSE Events (`server/repoStore.ts`):** Stores up to `MAX_REPOS_IN_RAM = 20` full `AnalyzedRepoData` snapshots with LRU eviction (`setRepoInRam`), lazily loads `.codebase-tutor-cache/*.json` on `getAnalyzedRepo` without rewriting every snapshot on startup, tracks `workerRuns` / `workerFallbacks` / `sseSubscribers` (`getRepoStoreStats`), and pushes stage updates via `subscribeRepositoryEvents`.
- **BM25 + Graph-Proximity Retrieval & Gemini Streaming (`server/retriever.ts`, `server/gemini.ts`):** Ranks symbols/files using BM25 (`k1 = 1.5`, `b = 0.75`), expands 1-hop callers/callees/imports/inheritance neighbors, packs evidence up to `MAX_EVIDENCE_CHARS = 24_000`, enforces `<untrusted_repo_evidence>` prompt boundaries, verifies citations against real files/lines, and streams answers via `generateGroundedExplanationStream`.
- **HTTP API, Auth, Observability & Persistence (`server/app.ts`, `server/db/`, `server/auth.ts`):** Cookie sessions + double-submit CSRF + Origin checks, GitHub/Google PKCE OAuth, AES-256-GCM encrypted user credentials (`secretCrypto.ts`), SQLite persistence, `X-Request-Id` request correlation + redacted structured JSON request logs, `/api/health` worker/RAM telemetry, `/api/repositories/:id/events` SSE stream, `/api/repositories/:id/diagrams/system_architecture/modules/:moduleId` drill-down, and `/api/chats/:chatId/messages/stream` chat SSE endpoint.

### Frontend (`src/`)
- **Code-Split Routing & Lazy Panels (`src/App.tsx`, `src/pages/WorkspacePage.tsx`):** `WorkspacePage`, `DocsPage`, `SettingsPage`, `SourceCodePanel`, `DiagramExplorerPanel`, and `OverviewWalkthroughPanel` are loaded on demand via `React.lazy` + `<Suspense>`.
- **Real-Time SSE Analysis & Chat Streaming (`src/pages/LandingPage.tsx`, `src/pages/WorkspacePage.tsx`):** Subscribes to `/api/repositories/:id/events` via `EventSource` (with fallback polling on stream error) and streams AI tutor responses word-by-word from `POST /api/chats/:chatId/messages/stream`.
- **Interactive Diagram Drill-Down & Bounded Audio Cache (`src/components/DiagramExplorerPanel.tsx`, `src/utils/speechAudio.ts`):** `system_architecture` module nodes offer **Expand Module Internals** + a **Back to Overview** breadcrumb; TTS `audioBlobUrlCache` enforces `MAX_CACHED_AUDIO_CLIPS = 24` LRU eviction calling `URL.revokeObjectURL`.

---

## 2. Changes Implemented on `architecture-and-perf-upgrade`

1. **Dependencies:** Installed `@babel/parser` alongside existing `elkjs` (`0.12.2`). (Note: installed `typescript@7.0.2` is the preview shim without `ts.createSourceFile`, so `@babel/parser` provides full JS/TS/JSX AST traversal in Node & worker threads.)
2. **AST Parsing, Multi-Language Support & Trace Index (`server/analyzer.ts`, `server/app.ts`):**
   - Replaced regex JS/TS symbol & import parsing with `@babel/parser` AST traversal and `tsconfig.json` / `jsconfig.json` path alias support.
   - Added Go, Rust, Java, C, and C++ structural symbol extraction.
   - Added pre-computed `traceIndex` and wired `/api/repositories/:id/trace` to use it before falling back to line scans.
3. **Worker Offloading, Streaming Decompression, Bounded Store & SSE (`server/analysisWorker.ts`, `server/github.ts`, `server/repoStore.ts`, `server/app.ts`):**
   - Replaced `zlib.gunzipSync` with streaming `zlib.createGunzip()` (`gunzipResponseStream`).
   - Offloaded analysis, graph, ELK layout, and walkthrough pipeline to `worker_threads` (`analysisWorker.ts`).
   - Added `MAX_REPOS_IN_RAM = 20` LRU eviction and removed eager startup cache re-parsing/re-writing.
   - Added `GET /api/repositories/:id/events` SSE endpoint and structured request logging / `/api/health` metrics (`X-Request-Id`, `reposInRam`, `workerRuns`, `workerFallbacks`, `sseSubscribers`).
4. **BM25 + Graph Retrieval & Gemini Streaming (`server/retriever.ts`, `server/gemini.ts`, `server/app.ts`):**
   - Upgraded `retrieveRepositoryEvidence` from token-substring / 8-block caps to BM25 + 1-hop graph expansion within a 24 KB evidence budget.
   - Added `generateGroundedExplanationStream` and `POST /api/chats/:chatId/messages/stream`.
5. **ELK DAG Layout & Module Drill-Down (`server/diagrams.ts`, `server/app.ts`, `src/components/DiagramExplorerPanel.tsx`):**
   - Added async `elkjs` layered layout (`applyElkLayout`, `generateAllDiagramsAsync`) and raised diagram caps (12 modules, 18 data-flow edges, 30 classes).
   - Added `buildModuleDrilldownDiagram` and `GET /api/repositories/:id/diagrams/system_architecture/modules/:moduleId` plus interactive canvas drill-down UI.
6. **Frontend Splitting, SSE Consumers & Memory Bounds (`src/App.tsx`, `src/pages/LandingPage.tsx`, `src/pages/WorkspacePage.tsx`, `src/utils/speechAudio.ts`):**
   - Lazy-loaded secondary routes and heavy workspace panels, cutting the main `dist/assets/index-*.js` entry bundle to **489.23 kB** (**146.85 kB gzip**).
   - Replaced tight analysis polling with `EventSource` SSE, enabled live streaming chat replies, and added a 24-clip LRU revocation cap on `audioBlobUrlCache`.
7. **Previous UI Polish Carried From `impeccable-ui-polish`:**
   - Icy blue/white rounded theme, Onest font consistency, Docs back navigation, light/dark code viewer header toggle with connected file explorer corners, `select-none` collapse toggles matching Antigravity panel toggle icons, and sign-out / delete-account controls moved to Settings.

---

## 3. Observed Verification Results

- `npm run lint` (`tsc --noEmit`): **Passed (0 errors)**
- `npm test` (`vitest run`): **Passed (`2 passed` files, `40 passed` tests)**
  - `tests/pipeline.test.ts`: **3 passed** (URL validation, TS/Py pipeline, plus new test for `tsconfig` `@/*` alias, JSX/re-export/Go AST extraction, `traceIndex`, `elkjs` diagram layout + drill-down, and BM25/1-hop retrieval)
  - `tests/server.test.ts`: **37 passed** (auth, CSRF, OAuth, GitHub App, key encryption, quota/retention, gzip limit, account deletion, plus `/api/health` metrics + `X-Request-Id`, `/trace`, module drill-down, and `/events` SSE)
- `npm run build` (`vite build`): **Passed in 2.43s**
  - Main entry bundle `dist/assets/index-D6KABkDm.js`: `489.23 kB` (`146.85 kB` gzip)
  - Split route/panel chunks include `WorkspacePage` (`90.04 kB`), `SettingsPage` (`50.22 kB`), `SourceCodePanel` (`28.54 kB`), and `DiagramExplorerPanel` (`388.12 kB`)

---

## 4. Remaining / Deferred Items (Not Yet Implemented)

1. **WASM Tree-sitter Grammars (`web-tree-sitter`):** Go/Rust/Java/C/C++ currently use structural brace parsing (`parseBraceLanguageFile`) rather than WASM Tree-sitter parsers.
2. **External Database & Object Storage for Repos:** Analyzed repository snapshots and file contents still live in single-process RAM LRU (`MAX_REPOS_IN_RAM = 20`) + local `.codebase-tutor-cache/*.json` rather than Postgres + shared object storage.
3. **CSS Theme Token Refactor (`src/index.css`) & Native Modals:** The dark-to-light CSS utility overrides in `src/index.css` and `window.confirm` / `window.prompt` / `alert` calls in chat/diagram components were left intact so existing icy-blue UI styling remained untouched.
4. **Frontend UI & E2E Tests / Desktop Packaging:** No React Testing Library component tests, Playwright E2E suite, or Tauri/Electron OS-keychain / loopback OAuth wrapper has been added yet.
