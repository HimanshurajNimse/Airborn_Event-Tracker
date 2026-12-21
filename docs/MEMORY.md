# Airborn Event Intelligence — Persistent Project Memory (`MEMORY.md`)

*Last updated: 21 December 2026 (IST)*

This file records verified facts about the project state, user preferences, and host environment so work can resume cleanly across sessions without re-discovering context.

---

## 1. Current Phase & Status

- **Completed & Verified**:
  - **Phase 0 — Source Governance, PRD Baseline & DPDP Docs**: Complete (`docs/PRD-v1.1.md`, `docs/SOURCE_AUDIT.md`, `docs/LEGAL_DPDP.md`).
  - **Phase 1 — Foundation**: Monorepo (`@airborn/shared`, `@airborn/worker`, `@airborn/web`, `crawler/`), 26-table + `events_fts` (FTS5) D1 schema, local seed data, Web Crypto OAuth + allowlist sessions, RBAC, CSRF, Quota Governor (`60%`/`80%`), read-cached scoring, HMAC `/api/v1/ingest`, 6-hour watchdog cron.
  - **Phase 2 — Discovery & Live QA Hardening**: Governance gate, polite HTTP fetcher (`robots.txt`, `ETag`/`Last-Modified`, SHA-256 skip, CAPTCHA/login stop), RSS/Sitemap/JSON-LD/HTML/whitelisted Playwright connectors, India `DD/MM` IST→UTC normaliser, `rapidfuzz` deduplication & multi-source conflict tracking, scoped D1 hydration, 48h refresh sponsorship cleanup, cross-run `source_count`, `409` duplicate source handling, manual URL ingestion & source registration UI.
  - **Figma Editorial UI Restyle + Dark Mode + Logo Icons + Chart Removal**: Complete:
    - Adopted the official Figma editorial palette (`#252923` forest charcoal, `#F3F1EA` warm parchment canvas, `#FFFFFF` cards, `#78816A` alpine olive accents, `#D8CBB3` sandstone, `Manrope` + `Inter`).
    - Added semantic CSS-variable Light/Dark mode theme system (`--ab-*`) with `@custom-variant dark (&:where(.dark, .dark *));`, `localStorage` persistence (`airborn_theme`), FOUC-prevention head script, and `<ThemeToggleButton />` in the top toolbar, Login card, and Legal page.
    - Deleted static placeholder `Event signals` chart (`chart-weekly-series.svg`) and expanded live `City coverage` card full-width.
    - Replaced generic app/tab icons with square `#252923` rounded icons featuring the official white stacked `AIR` / `BORN` wordmark (`favicon.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, embedded `icon.svg`).
  - **Official Logo Icons & Dark Mode & Chart Removal**: Complete (deleted static placeholder `chart-weekly-series.svg`, generated square rounded `#252923` logo icons, added semantic `--ab-*` Light/Dark theme system with FOUC prevention).
  - **Phase 3 — Intelligence**: Complete & verified:
    - Added shared `FEEDBACK_SIGNAL_WEIGHTS`, `ScoringWeightsConfig`, `ScoringWeightsSchema`, `SponsorshipVerifyPatchSchema`, `OnboardingSeedSchema`, and `DpdpRedactionSchema`.
    - Upgraded scoring engine (`apps/worker/src/scoring/engine.ts`) with dynamic D1 `scoring_weights`, Bayesian shrinkage (`k=5`, 90-day decay, `0.3×` dampened category feedback so one rejection never collapses a category), rejected-evidence exclusion, and full `inputs_hash` invalidation.
    - Added Worker API routes: `POST /api/v1/events/:id/feedback`, `GET /api/v1/recommendations`, `GET /api/v1/sponsorship`, `PATCH /api/v1/sponsorship/:id`, `GET /api/v1/organizers`, `DELETE /api/v1/organizers/:id/personal-data` (admin-only PII-free audited redaction).
    - Built `SponsorshipPage.tsx` (Opportunities + CSV export + Organizers & DPDP tabs, Light/Dark `--ab-*`), upgraded `EventDetailPage.tsx` (live feedback bar & inline Verify/Reject), `DashboardPage.tsx` (recommendations reasons), `AdminPage.tsx` (editable scoring model + onboarding seed wizard), and wired `/sponsorship` in `App.tsx`.
    - Automated verification: `npm run build` PASS (`124.61 KiB` JS gzip / `7.01 KiB` CSS gzip), Vitest `14/14` PASS (4 files using isolated `test/fixtures/test-seed.sql`), Python `pytest` `6/6` PASS, `wrangler deploy --dry-run` PASS.
  - **Zero-Assumed-Dates Hardening & Live Official Scrape**: Complete & verified:
    - Removed all synthetic `*.example.org` events and invented dates from `apps/worker/seeds/seed.sql` (moved offline test seed to `apps/worker/test/fixtures/test-seed.sql`).
    - Hardened `parse_india_datetime_with_precision` (`crawler/airborn_crawler/normalise.py`) with `REQUIRE_PARTS=['day','month','year']`, `PARSERS=['custom-formats','absolute-time']`, mandatory 4-digit year (`20xx`), `TBC`/`Last checked`/`Last edition` rejection, spaced-ordinal normalization (`17 th January 2027`), and `start_time_explicit` provenance tracking.
    - Upgraded `html.py` (decomposes `<script>`/`<style>`/`<footer>` so `__NEXT_DATA__` timestamps never leak, scrapes official flipcards & race calendar directories, skips generic `EventOverview`/`Why:` headings, and prevents forcing default city hints onto non-Maharashtra Indian cities).
    - Added HMAC-authenticated `GET /api/v1/crawler/sources` + live official date scraping on `POST /api/v1/admin/discovery/paste-url` (`apps/worker/src/index.ts`), connected `airborn_crawler.pipeline` (`trust_env=False` for loopback Worker + `.dev.vars` HMAC secret resolution), and ran a live official scrape.
  - **Internet Event Verification Agent & Past-Edition Lifecycle Filtering**: Complete & verified:
    - Added `crawler/airborn_crawler/verifier_agent.py` (`verify_events_on_internet`), wired into `pipeline.py` by default on live crawls, plus Worker live verification routes `POST /api/v1/events/:id/verify-internet` and `POST /api/v1/admin/verify-all-internet` (exposed as `Verify on official site ↻` on Event Profile and `✓ Verify all on internet` on Data Sources).
    - Added multi-day `DD–DD Month YYYY` range scraping (`start_at_utc` + `end_at_utc`), registered 3 verified official Jumping Gorilla Maharashtra trail ultra sources (`The Trimbak Ultra` Nashik 27–28 Nov 2027, `Satmal Fortline Ultra` Nashik 18–19 Sep 2027, `The Great Mawla Ghaati Ultra` Pune 17–20 Jun 2027), and filtered slogan `<h1>` tags.
    - Automatically classifies any event before today in IST as `status = 'completed'` (including `NDA Marathon` after the verifier agent discovered its linked `racemart.in` page was a `2023-10-15` past edition!) and hides `completed`/`cancelled` events by default from `Overview`, `Discover events`, `Recommendations`, and `Sponsorship intel` (still accessible via `Completed (past editions)` filter on `Discover events`).
    - Set `build: { emptyOutDir: false }` in `apps/web/vite.config.ts` to prevent Windows OneDrive sync locks on `dist/icon-192.png`.
    - Automated verification: `npm run build` PASS (`125.16 KiB` JS gzip / `7.01 KiB` CSS gzip), Vitest `16/16` PASS (4 files), Python `pytest` `8/8` PASS.
  - **Free-Tier Automation Refinement (GitHub Actions + Quota Preflight + Stateless Conditional Cache + 6h Self-Healing Watchdog)**: Complete & verified:
    - Added `.github/workflows/ci.yml`, `.github/workflows/crawl.yml` (jittered daily `17 0 * * *`, 48h `23 12 */2 * *`, weekly Monday `41 1 * * 1`, and `workflow_dispatch` with `run_type` + `ignore_conditional_cache`), and `.github/workflows/weekly-maintenance.yml` (`verify_only` + `/api/v1/health` sweep), using `concurrency` groups, `timeout-minutes: 8–12`, and `astral-sh/setup-uv@v5` caching (~75 Actions mins/month, `₹0`).
    - Upgraded HMAC-protected `GET /api/v1/crawler/sources` to export `quota_gate`, `conditional_cache` (`ETag`, `Last-Modified`, `content_hash` from D1 `event_sources`), and `events_to_verify` (`TBC` & upcoming events).
    - Upgraded `PoliteCrawlerClient.seed_conditional_cache` (`governance.py`) and `pipeline.py` (`filter_sources_for_quota_gate`, `--run-type verify_only` / `refresh_48h`, `--ignore-conditional-cache`) so stateless GitHub Actions crawlers skip unchanged pages (`8/8` live Maharashtra sources skipped in `17s` with `0` redundant D1 event writes on repeat run) and exit cleanly in `<1s` if D1 writes exceed `80%`.
    - Upgraded single free Cloudflare Worker 6-hour cron `runDispatcherWatchdog` (`0 */6 * * *`) to auto-sweep past-dated `confirmed` events to `completed`, auto-redact expired DPDP organizer contacts (`organizer.dpdp_retention_auto_redacted` PII-free audit log), prune expired/revoked `sessions` & `>90d` read notifications, ignore its own `dispatcher_watchdog` rows when measuring crawl staleness, and optionally self-heal by dispatching GitHub Actions `crawl.yml` if stale `>36h`.
  - **Phase 4 — Workflow, Outreach & Free Distribution Channels**: Complete & verified:
    - Shared schemas & constants (`packages/shared/`): `OUTREACH_CHANNELS`, `PITCH_TEMPLATES`, `CreatePipelineItemSchema`, `CreateOutreachRecordSchema`, `CreatePitchDraftSchema`, `PatchPitchDraftSchema`, `PublicSubmissionSchema`, `ModerateSubmissionSchema`, `TelegramAlertPrefsSchema`, `CalendarTokenCreateSchema`.
    - Modular Worker routes (`apps/worker/src/phase4/routes.ts`): 8-stage Pipeline Kanban CRUD + `409` duplicate guard + manual Outreach logging + 6h watchdog single overdue reminder; grounded deterministic Pitch Draft generator (`sourced_stats_json`, `is_ai_polished = false` default, `draft` → `reviewed` → `used`, never auto-sent); public `/api/v1/submissions` (honeypot trap, optional Cloudflare Turnstile, 5/hr per-IP-hash rate limit, mandatory DPDP consent, never auto-published) + staff moderation queue (`approve` atomically creates organizer + event + FTS5 + `organizer_submitted` sponsorship opportunity); free Telegram Bot 15m one-time link code + secret-verified `/api/v1/telegram/webhook` + 6 alert toggles; revocable/rotatable RFC 5545 `.ics` calendar feeds (`/api/v1/calendar/:token.ics`); and Recurring Event `Forecast (inferred)` engine (`GET /api/v1/forecasts`, `POST /api/v1/forecasts/refresh`).
    - Python recurring event forecaster (`crawler/airborn_crawler/forecaster.py`) with median month/day/lead-time cadence detection and `low`/`medium`/`high` confidence.
    - Editorial Light/Dark UI (`apps/web/`): `PipelinePage.tsx` (8-stage Kanban, deal inspector, outreach logger, pitch draft workspace), `PublicSubmitPage.tsx` (`/submit`), `SubmissionsPage.tsx` (`/submissions`), `DistributionsPanel.tsx` (Settings → `Distributions & alerts` tab), and `+ Add to pipeline` button on `EventDetailPage.tsx`.
    - Automated verification: `npm run build` PASS (`134.99 KiB` gzip web JS), Vitest `21/21` PASS (5 files), Python `pytest` `9/9` PASS, `wrangler deploy --dry-run` PASS (`79.74 KiB` gzip).
  - **Phase 5 — Tiered Cited Research Assistant (V1 Complete)**: Complete & verified:
    - Added `AssistantQuerySchema` (`packages/shared/src/schemas.ts`) and optional `AI` / `VECTORIZE` bindings (`apps/worker/src/types.ts`).
    - Built 3-tier cited retrieval engine (`apps/worker/src/phase5/assistant.ts`): deterministic natural-language intent & conversational stopword parser (`parseQuestionIntent`), Tier 1 D1 `events_fts` (FTS5) + scoped `hydrateAndScoreEvents` (`WHERE id IN (...)`) + `[C1]..[Cn]` verifiable source citations (`0` Neurons, `₹0`), optional Tier 2 Cloudflare Vectorize semantic recall (`@cf/baai/bge-small-en-v1.5`), optional Tier 3 Workers AI grounded summary (`@cf/meta/llama-3.1-8b-instruct-fast`), and automatic Quota Governor `>80%` Neuron fallback to Tier 1.
    - Built editorial Light/Dark `AssistantPage.tsx` (`/assistant`) with active tier & Neuron budget pills, 1-click starter prompts, city/discipline/forecast/past-edition scope controls, parsed intent chips, grounded synthesis, matched event cards (`+ Pipeline` action), and verifiable `[C1]..[Cn]` source citations ledger; wired `/assistant` in `App.tsx` (100% of navigation links now live).
    - Automated & live browser verification: `npm run build` PASS (`137.06 KiB` gzip web JS), Vitest `25/25` PASS (6 files), Python `pytest` `9/9` PASS, `wrangler deploy --dry-run` PASS (`86.41 KiB` gzip vs `3 MB` free limit), and live browser `/assistant` walkthrough `5/5` PASS (`0` console/HTTP errors).
- **Current Checkpoint**: **All V1 Phases (0–5) Complete & Verified** — ready for optional Cloudflare Workers Free + D1 + GitHub Actions production deployment.
- **Local Dev Servers**: **Running** (`http://localhost:5173` and `http://127.0.0.1:8787`, task `task-1047`) after full Phases 0–4 end-to-end verification (`9/9` live browser flows PASS, `21/21` Vitest PASS, `9/9` Python `pytest` PASS).

---

## 2. User Preferences & Working Agreements

- **Execution Cadence**: **Option A** — build phase by phase and pause at checkpoints for user review before starting the next phase.
- **Default Environment**: Local-first (`wrangler dev --ip 127.0.0.1 --port 8787 --local` + local D1 + Vite `localhost:5173`).
- **Default Seeded Allowlist Accounts**:
  - Admin: `admin@airborn.local` (`Aarav Kulkarni (Admin)`)
  - Planner: `planner@airborn.local` (`Meera Deshmukh (Planner)`)
  - Viewer: `viewer@airborn.local` (`Rohan Joshi (Viewer)`)
- **UI & Branding Preferences**:
  - Editorial AIRBORN look inspired by Figma file `BFbaqiYW4xt3msg7wIX45Z` (`Overview`, `Discover events`, `Event profile`, `Data sources`, `Settings & administration`).
  - Both **Light mode** (default, warm parchment Figma aesthetic) and **Dark mode** (forest charcoal) via top-toolbar toggle.
  - Official `AIRBORN` stacked logo used for both sidebar header and app/browser tab icons.
  - **No fake/static charts** on the dashboard — every visual widget must reflect live D1 data.
- **Documentation Requirement**: Always keep `docs/AGENT.md`, `docs/MEMORY.md`, `docs/DECISIONS.md`, and `docs/WORKFLOW.md` updated alongside `docs/QA_AND_CHANGELOG.md` (recording edge cases, test cases, failures, successes, and changes).
- **Server Lifecycle**: Keep dev servers stopped when not actively testing/previewing.

---

## 3. Host Machine & Environment Notes

- **OS & Shell**: Windows (Windows PowerShell 5.1 — no `&&`/`||` chaining; use `;` and check `$LASTEXITCODE`).
- **Workspace Path**: `C:\Users\deven\OneDrive\Desktop\AirBorn` (inside OneDrive Desktop sync folder).
- **Tooling**:
  - Node.js `v24.20.0`, npm `11.19.0` (`pnpm` is not installed).
  - System default `python` is `3.14.0`, so `crawler/` uses `uv` (`0.13.13`) pinned to CPython `3.12.3` (`requires-python = ">=3.12,<3.14"`).
  - Git `2.53.0.windows.2` initialized on branch `main`.
- **Known Host Quirks**:
  - Windows `curl.exe` using Schannel behind the sandbox proxy may fail revocation checks (`SEC_E_UNTRUSTED_ROOT` / exit `60`); pass `--cacert $env:SSL_CERT_FILE --ssl-no-revoke` when fetching HTTPS assets with `curl.exe`.
  - Windows `localhost` can resolve to IPv6 `::1`; Wrangler dev is pinned to `--ip 127.0.0.1 --port 8787` to align with Vite's proxy.
  - The built-in `browser` subagent hit `RESOURCE_EXHAUSTED` (429) on `flash` during the last visual pass; avoid spawning it unnecessarily when quota-limited.
  - Full 9-flow live browser E2E walkthrough across `/submit`, `/`, `/events`, `/events/:id`, `/sponsorship`, `/pipeline`, `/submissions`, `/sources`, and `/settings` (`Distributions & alerts`) verified in both Light and Dark modes (`0` console/HTTP errors).

---

## 4. Open Items & Pending Next Steps

- **Optional Next Step (Cloudflare Free + GitHub Actions Cloud Cutover)**: Create production D1 (`wrangler d1 create airborn-events-db`), run `wrangler d1 migrations apply` + `seed.sql`, set `INGEST_HMAC_SECRET` & Google/GitHub OAuth secrets, deploy Worker + PWA assets (`wrangler deploy`), and configure `AIRBORN_WORKER_URL` + `INGEST_HMAC_SECRET` in GitHub Repository Secrets.
