# Plupus (`codebase-tutor`) — Project Bible

> **Living Source of Truth:** Keep this document updated whenever a core product rule, UI convention, feature boundary, or deployment workflow changes. Every agent session loads this file so Plupus never drifts from its identity, theme, or engineering standards.

---

## 1. Product Identity & Core Philosophy

- **Name & Brand:** **Plupus** (`codebase-tutor`) — Interactive Codebase Understanding.
  - **Logo & Wordmark:** Octopus mark (`/brand/plupus-logo.png`) + `PLUPUS` display wordmark (`Nerko One`), UI font `Onest`, code font `JetBrains Mono`.
- **Golden Rule — "Evidence Before Explanations":**
  - Plupus **never executes** imported repository code.
  - Static AST and config parsers extract files, symbols, imports, routes, workflows, and call edges into a canonical knowledge graph *before* any AI prompt runs.
  - Every diagram node, Code Wiki chapter, and Tutor Chat answer must ground claims in verifiable file paths and line ranges (`Verified`, `Inferred`, or honestly `Not found / Unavailable` — never fabricated nodes).
- **Onboarding & Access Model ("Explore Free With Zero Key, BYOK for Deep AI"):**
  - **Works with NO Gemini API key:**
    - Guests can explore the featured demo (`DietrichGebert/ponytail`) immediately in read-only mode.
    - Signed-in users can import & analyze **1 custom public GitHub repository** (`FREE_CUSTOM_REPO_LIMIT = 1`) with zero Gemini API key and use: **Overview & Walkthrough**, all **6 Synchronized Diagrams** (+ module drill-down & PNG/SVG/JSON export), **File Explorer**, read-only **Monaco Source Code Viewer**, $O(1)$ **Symbol Trace** (`/trace`), deterministic **Code Wiki** chapters, **0-tok Browser Voice** TTS, and the static **Interview Q&A** question bank.
  - **Unlocked with User's Google Gemini API Key (BYOK):**
    - **Tutor Chat** (streaming SSE `/messages/stream` with automatic JSON `/messages` fallback & inline code-trace chips), **Code Wiki "Deepen with AI"**, **Interview Q&A AI answers**, **Mock Interviews** with AI grading scorecard (deletion-proof lifetime free limit `FREE_MOCK_TEST_LIMIT = 1` tracked via `gemini_daily_usage` sentinel `mock_tests_total`), and **Cloud Gemini Lite TTS**.
  - **Private GitHub Repositories:**
    - Require a user-saved GitHub PAT or GitHub OAuth/App connection.
    - Strictly **memory-only** (2-hour idle RAM eviction, never written to disk `.codebase-tutor-cache` or Supabase Storage, and never publicly shareable).

---

## 2. Visual Vibe, Theme & Non-Negotiable UI Guardrails

Plupus has a calm, high-craft developer-tool aesthetic with two synchronized themes:

1. **Light Theme (Default — "Icy Sky-Blue Frosted Glass"):**
   - Canvas `#f4f7f9`, icy sky-blue borders (`#adcfe1` / `#9ec6dc`), deep slate-navy ink (`#132834`), translucent frosted sky-blue cards and pill navigation (`TopNav.tsx`), crisp sky-blue primary CTAs (`sky-500` / `sky-400`).
2. **Dark Theme ("Crisp Obsidian Black & White"):**
   - Deep obsidian surfaces (`#0B0D10`, `#111419`, `#141820`, `#1c1c21`), subtle borders (`#232832` / `rgba(255,255,255,0.08)`), crisp white/zinc typography (`#F9FAFB`, `#E6E9EF`, `#9CA3AF`), sky-blue active accents.

### Strict UI Rules (Never Break These)
- **Use Existing Theme Token Classes:** Components use the canonical dark-first palette (`bg-[#0B0D10]`, `bg-[#111419]`, `bg-[#141820]`, `border-[#232832]`, `text-[#F9FAFB]`, `text-[#E6E9EF]`, `text-[#9CA3AF]`, `bg-sky-500`, `text-sky-400`), which `src/index.css` automatically remaps for `html:not(.dark)`. Do not invent off-palette background colors that bypass `src/index.css`.
- **NO Yellow or Amber Accents Anywhere in UI:** Never introduce `amber-*` or `yellow-*` banners, badges, borders, or text. Use **sky-blue** (`sky-*`) for informational/inferred states, **emerald** (`emerald-*`) for verified/success states, **rose** (`rose-*`) for errors, and neutral slate/zinc for muted states.
- **No Nested White Sub-Boxes:** Keep Settings and cards clean without nested white-on-light sub-panel boxes.
- **Overlay & Stacking Discipline:** Custom dropdowns (`ThemedSelect.tsx`) and floating menus must portal into `document.body` (`position: fixed`, `z-[9999]`) or sit above workspace panel stacking contexts so they are never clipped behind panels.
- **Clean Navigation Chrome:** Keep the `TopNav` pill uncluttered — borderless Sun/Moon theme icon, right-aligned `Documentation` & `Guide` links for guests, and smooth hash scrolling (`/docs#guide`).

---

## 3. Core Feature Map

| Area | Key Files | Core Behavior |
| :--- | :--- | :--- |
| **Explore & Import** | `src/pages/LandingPage.tsx`, `server/github.ts`, `server/repoStore.ts` | Guest Ponytail demo card; signed-in GitHub repo importer (SSE progress via `/api/repositories/:id/events`), 1-custom-repo free cap, inline BYOK & GitHub token setup. |
| **Static Analyzer & Graph** | `server/analyzer.ts`, `server/analysisWorker.ts`, `server/graph.ts`, `server/diagrams.ts` | Worker-thread pipeline; `@babel/parser` JS/TS/JSX/TSX AST + `tsconfig` aliases; Python, brace languages (Go/Rust/Java/C/C++), Shell, GitHub Actions YAML, Dockerfile/Compose; `elkjs` layered DAG layout; $O(1)$ `traceIndex`. |
| **6 Synchronized Diagrams** | `src/components/DiagramExplorerPanel.tsx`, `src/components/MermaidDiagram.tsx` | System Architecture (with module internals drill-down), Data Flow, Sequence Diagrams, CI/CD Pipeline, Deployment, Class Diagrams; Interactive React Flow & Mermaid modes; node search/focus; PNG/SVG/JSON export. |
| **Files & Source Viewer** | `src/components/FileExplorerPanel.tsx`, `src/components/SourceCodePanel.tsx` | Auto-expanding directory tree, filename filter, read-only Monaco viewer, line-range citation highlights, symbol jumper, drag-code-to-chat attachments. |
| **Overview & Code Wiki** | `src/components/OverviewWalkthroughPanel.tsx`, `server/wiki.ts` | Stack/entry-point overview, guided walkthrough checklist, deterministic Code Wiki chapters + optional Gemini *"Deepen with AI"* & *"Ask Tutor"*. |
| **Tutor Chat & Voice** | `src/components/ChatPanel.tsx`, `src/utils/speechAudio.ts`, `server/retriever.ts`, `server/gemini.ts` | BM25 + 1-hop graph retrieval (`24 KB` evidence budget), SSE streaming + JSON fallback, clickable file/symbol trace chips, drag-and-drop code context, `0-tok` Browser TTS & Lite TTS (24-clip LRU audio cache), JSON/Markdown export. |
| **Interview Prep** | `src/components/InterviewPanel.tsx`, `src/data/interviewQuestions.ts` | Repo-tailored Q&A bank (ephemeral client session + Markdown *Download & Clear*) and turn-by-turn AI Mock Interviews with graded scorecards (1 free lifetime mock test). |
| **Auth, Vault & Settings** | `src/pages/AuthPages.tsx`, `src/pages/SettingsPage.tsx`, `server/auth.ts`, `server/secretCrypto.ts` | Argon2id auth + strict email format & DNS MX check, Google & GitHub PKCE OAuth, AES-256-GCM encrypted user keys (`tryDecryptStoredUserKey` cross-env safety), session revocation, cache clear, account deletion. |
| **Docs & Guide** | `src/pages/DocsPage.tsx` | Architecture documentation, confidence levels, No-Key vs. BYOK breakdown, and interactive feature guide (`/docs` & `/docs#guide`). |

---

## 4. Infrastructure, Persistence & Security Invariants

- **Runtime:** Node 24 (`.nvmrc` = `24`), Express 4 + Vite SPA build (`dist/`). Needs a persistent Node host (cannot run full-stack on serverless-only hosts like Netlify/Vercel).
- **Database & Snapshot Persistence:**
  - Local `better-sqlite3` (`server/db/index.ts`, migrations `001`–`006`).
  - **Supabase Sync (`server/db/supabaseSync.ts`):** Cold-start PostgREST hydration + async write-through across 15 RLS-enabled Postgres tables (`service_role` granted; `sb_secret_` keys sent in `apikey` header only, never `Authorization: Bearer`) + private `repo-snapshots` Storage bucket for public repo `.json.gz` snapshots.
- **Production Deployment (Render + Supabase):**
  - **Render Free Web Service (Oregon / US West — required to avoid Gemini geo-blocks):** `srv-dc81nkek1f9s73bj8amg` (`https://plupus.onrender.com`).
  - **Memory Guardrails:** `startCommand: node --max-old-space-size=384 server.ts`, `MAX_REPOS_IN_RAM=4`, `MAX_ARCHIVE_BYTES=25MB`.
  - **Render API Rule:** Never modify Render service settings or env vars via the Render API without explicit user approval.

---

## 5. Git, CI/CD & Release Workflow (Mandatory)

- **Production Branch:** `v1.3.1` (Render blind `autoDeploy` is set to `"no"` — deployments are gated behind GitHub Actions).
- **Whenever the user asks to push changes to Git, ALWAYS follow this exact sequence:**
  1. **Verify locally first:** Run `npm run lint` (`tsc --noEmit`) and `npm test` (`vitest run`) — fix all errors before committing.
  2. **Feature branch first:** Create a descriptive feature branch, commit the minimal complete change, and push the feature branch (`git push -u origin <feature-branch>`).
  3. **Merge into `v1.3.1` & push separately:** Switch to `v1.3.1`, merge with `git merge --no-ff <feature-branch>`, and push `v1.3.1` in its own push (`git push origin v1.3.1`) so GitHub Actions reliably receives the `v1.3.1` push event.
  4. **CI Gate → Render Deploy → Health Check:** `.github/workflows/ci-deploy.yml` runs Node 24 `lint` + `test` + `build`, triggers Render deploy via `secrets.RENDER_API_KEY`, waits for `"status": "live"`, and verifies `https://plupus.onrender.com/api/health` returns HTTP `200`.
- **Stashed Prototype Work Note:** Experimental 8-step expansion items (Tree-sitter WASM, Trace Flow, PR Diff Explainer, Share Links, Workspace Persistence, updated Docs) are stored locally in `git stash` (`stash@{0}: wip-8-step-features-and-docs`). Do not drop or push them unless the user asks to review/apply specific items.
