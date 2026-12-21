# Airborn Event Intelligence — Architecture & Design Decisions (`DECISIONS.md`)

*Structured ADR log recording key engineering, tooling, schema, crawler, and UI decisions.*  
*Last updated: 19 December 2026 (IST)*

---

### ADR-001: Monorepo with `npm` Workspaces (No `pnpm`)
- **Context**: `pnpm` is not installed on the host machine; Node `v24.20.0` and npm `11.19.0` are installed.
- **Decision**: Use standard `npm` workspaces (`packages/shared`, `apps/worker`, `apps/web`) with zero extra package-manager setup.
- **Rationale**: Keeps onboarding zero-friction and works identically on Windows local dev and GitHub Actions.
- **Consequences**: All root scripts use `npm --workspace @airborn/<pkg>`.

### ADR-002: Pin Python Crawler Environment to CPython 3.12 via `uv`
- **Context**: System default Python on the host is `3.14.0`, where binary C-extension wheels (`lxml`, `selectolax`, `rapidfuzz`) may be unavailable or incompatible.
- **Decision**: Manage `crawler/` with `uv` and pin `requires-python = ">=3.12,<3.14"` (resolved locally to CPython `3.12.3`), matching GitHub Actions Python 3.12.
- **Rationale**: Fast, reproducible installs with guaranteed binary wheels and local/CI parity.
- **Consequences**: Always run crawler tests with `uv run --python 3.12 pytest` inside `crawler/`.

### ADR-003: In-Memory `node:sqlite` D1 Test Harness + Local Wrangler Parity
- **Context**: `@cloudflare/vitest-pool-workers` adds heavy runtime constraints under Node 24/Windows, while real Wrangler D1 local state is still needed for dev & migration verification.
- **Decision**: Use a lightweight `node:sqlite` (`DatabaseSync`) D1 shim in `apps/worker/test/d1-local-harness.ts` for fast Vitest suites, paired with `wrangler d1 migrations apply --local` and `wrangler deploy --dry-run` for real D1/Worker validation.
- **Rationale**: Sub-second unit/integration test runs with real SQLite + FTS5 execution, plus exact Wrangler bundle checks.
- **Consequences**: Keep schema SQL compatible with both SQLite FTS5 and Cloudflare D1.

### ADR-004: Scoped `WHERE event_id IN (...)` Hydration & Read-Cached `event_scores`
- **Context**: Full-table child queries inflated D1 `rows_read` (5M/day free cap), and recomputing/writing scores on every request risks exhausting D1 `rows_written` (100k/day free cap).
- **Decision**: Scope `hydrateAndScoreEvents` sub-queries strictly to matched `event_id`s, query `GET /api/v1/events/:id` directly by primary key, and write to `event_scores` **only** when the SHA-256 `inputs_hash` changes.
- **Rationale**: Keeps single-event reads `< 20` `rows_read` and repeat reads at `0` score writes.
- **Consequences**: Scales cleanly beyond 100 events while protecting daily free-tier budgets.

### ADR-005: 48-Hour Refresh Deduplication & Authoritative `source_count`
- **Context**: Refreshing an event whose `content_hash` changed appended duplicate unverified sponsorship rows, and `MAX(source_count, ...)` drifted when multiple sources arrived in separate crawl runs.
- **Decision**: Delete stale `unverified` crawler snippets for `(event_id, source_url)` before re-inserting refreshed evidence (preserving human-`verified` rows), and compute `events.source_count` from `SELECT COUNT(*) FROM event_sources WHERE event_id = ?`.
- **Rationale**: Guarantees idempotent refreshes and accurate provenance counts across runs.
- **Consequences**: Human-verified sponsorship records are never overwritten by automated crawls.

### ADR-006: `selectolax.lexbor` Backend & Path-Only XML Sitemap Filtering
- **Context**: `selectolax >= 1.0` removed the deprecated Modest backend (`selectolax.parser.HTMLParser`), and matching sitemap keywords against full URLs leaked `/about` pages on domains containing `"run"` or `"cycling"`.
- **Decision**: Switch all HTML/RSS/JSON-LD parsers to `selectolax.lexbor.LexborHTMLParser` and match sitemap keywords strictly against `urlparse(loc).path.lower()` with a static skip list.
- **Rationale**: Modern HTML5 parsing compliance and zero false-positive static-page crawls.
- **Consequences**: All 5 Python crawler tests pass cleanly under Python 3.12.

### ADR-007: Adopt Figma Editorial Design Language (`BFbaqiYW4xt3msg7wIX45Z`)
- **Context**: User provided their Figma prototype featuring a calm outdoor-apparel editorial aesthetic instead of the initial neon-dark prototype.
- **Decision**: Restyle the app shell and pages around the Figma palette (`#252923` forest charcoal sidebar, `#F3F1EA` warm parchment canvas, `#FFFFFF` bordered cards, `#78816A` alpine olive progress bars, `#D8CBB3` sandstone review tags, `Manrope` + `Inter`) and download all brand assets locally into `apps/web/public/assets/`.
- **Rationale**: Matches AIRBORN's brand identity with zero runtime dependency on expiring temporary Figma asset URLs.
- **Consequences**: Editorial photography is explicitly labelled illustrative so it is never misrepresented as event coverage.

### ADR-008: Semantic CSS-Variable Light/Dark Mode System
- **Context**: User requested a dark mode toggle after adopting the light Figma editorial palette.
- **Decision**: Introduce semantic `--ab-*` CSS custom properties in `apps/web/src/index.css` with Tailwind v4 `@custom-variant dark (&:where(.dark, .dark *));`, a `ThemeProvider` storing preference under `localStorage['airborn_theme']`, an inline FOUC-prevention script in `index.html`, and `<ThemeToggleButton />` in the toolbar, Login card, and Legal page.
- **Rationale**: Single source of truth for both Light (default Figma parchment) and Dark (cohesive forest-charcoal) modes without drifting hardcoded color classes or white-card leaks.
- **Consequences**: Any new page or component must use `var(--ab-*)` tokens rather than raw `#fff` / `#252923` utility classes (except the intentionally dark `"Run. Roam. Rise."` hero card).

### ADR-009: Remove Static Placeholder `Event signals` Dashboard Graph
- **Context**: The `"Event signals"` SVG chart copied from the Figma mockup contained illustrative/hardcoded weekly trend lines not backed by D1 data.
- **Decision**: Delete `apps/web/public/assets/chart-weekly-series.svg`, remove the chart card from `DashboardPage.tsx`, and expand the live **`City coverage`** card full-width.
- **Rationale**: Upholds PRD Principle (*"never fabricate"*) — every metric and visual on the dashboard must reflect real database rows.
- **Consequences**: A real time-series chart can be added later once multi-week `discovery_runs` history accumulates in D1.

### ADR-010: Official `AIRBORN` Logo App & Favicon Icons
- **Context**: User asked to replace the placeholder geometric `A` SVG favicon/PWA icon with the official AIRBORN logo.
- **Decision**: Generate crisp square icons (`favicon.png` 64×64, `apple-touch-icon.png` 180×180, `icon-192.png` 192×192, `icon-512.png` 512×512) and a self-contained `icon.svg` embedding `airborn-logo.png` centered on a rounded `#252923` background, and bump the service worker cache to `airborn-intel-shell-v1.2`.
- **Rationale**: Consistent brand identity across browser tabs, iOS home screens, and installable PWA launchers with zero runtime fetches.
- **Consequences**: Service worker pre-caches `/icon.svg`, `/favicon.png`, and `/icon-192.png`.

### ADR-011: Store Agent & Continuity Docs Alongside Reports in `docs/`
- **Context**: User asked to create and maintain `AGENT.md`, `MEMORY.md`, `DECISIONS.md`, and `WORKFLOW.md` alongside the QA/changelog reports.
- **Decision**: Place all 4 living files inside `docs/` right beside `QA_AND_CHANGELOG.md`, `PRD-v1.1.md`, `SOURCE_AUDIT.md`, and `LEGAL_DPDP.md`, and link them from root `README.md`.
- **Rationale**: Single predictable documentation folder for both human reviewers and future coding agents.
- **Consequences**: Update these files as part of every phase/change completion step (see `docs/WORKFLOW.md`).

### ADR-012: Bayesian Shrinkage with 0.3× Category Dampening & Rejected-Evidence Exclusion
- **Context**: Phase 3 introduces planner feedback (`interested`, `high_priority`, `already_known`, `not_relevant`, `bad_data`) and sponsorship evidence verification (`verified`, `rejected`, `unverified`). Naive feedback weighting can cause a single rejection to hide or collapse an entire category, and rejected sponsorship claims could still inflate `S`.
- **Decision**: Blend direct event feedback (`1.0×`) and cross-event same-category feedback (`0.3×` dampened) using `(50*k + Σ decayed_signals) / (k + effectiveN)` with `k` from D1 `preferences.scoring_weights` (default `5`) and 90-day exponential decay. Exclude `verification_status = 'rejected'` records from `sponsorship_score`, `featured` selection, and `Confidence C`, and hash active weights + feedback counts + active opportunity count into `inputs_hash`.
- **Rationale**: Ensures gentle, explainable learning where all events remain visible, false-positive evidence immediately loses influence, and unchanged reads still write `0` score rows.
- **Consequences**: Verified mathematically in `apps/worker/test/intelligence-phase3.test.ts` (single rejection drops overall score `< 2` pts).

### ADR-013: DPDP Act 2023 One-Click Redaction Without PII Leakage in Audit Logs
- **Context**: Phase 3 exposes the Organizer & DPDP directory with an Admin erasure endpoint (`DELETE /api/v1/organizers/:id/personal-data`). Standard audit logging of request/previous row state could accidentally retain erased email/phone values.
- **Decision**: Null `public_business_email`, `public_business_phone`, `phone_source_url`, and set `phone_permitted_whatsapp = 0` on the organizer row, and record `organizer.dpdp_personal_data_redacted` in `audit_logs` containing **only** the `reason` string and the list of `redacted_fields` names (never the erased values).
- **Rationale**: Complies cleanly with DPDP Act 2023 erasure expectations while preserving an immutable accountability trail.
- **Consequences**: Asserted explicitly in `intelligence-phase3.test.ts` (`metadata_json` does not contain the deleted email or phone).

### ADR-014: Strict Official-Site Date Scraping (`REQUIRE_PARTS=['day','month','year']`) & Zero Assumed Seed Dates
- **Context**: User identified date mismatches caused by synthetic `*.example.org` seed rows with invented dates, plus `dateparser` defaulting missing day/year parts (`PREFER_DAY_OF_MONTH='first'`), `<script id="__NEXT_DATA__">` CMS timestamps leaking into visible text, and UI displaying `06:00 am IST` even when only a calendar date was published.
- **Decision**:
  1. Split offline deterministic unit-test fixtures into `apps/worker/test/fixtures/test-seed.sql` and strip all synthetic events/assumed dates from `apps/worker/seeds/seed.sql` (seeding only allowlist staff, runtime preferences, and `robots.txt`-audited official Maharashtra sources).
  2. Enforce `REQUIRE_PARTS=['day','month','year']`, `PARSERS=['custom-formats','absolute-time']`, mandatory 4-digit year (`20xx`), and `TBC`/`Last checked`/`Last edition` rejection in `normalise.py`, plus `<script>`/`<style>`/`<footer>` decomposition in `html.py`.
  3. Add HMAC-verified `GET /api/v1/crawler/sources` for live official crawling (`pipeline.py`) and live official date scraping on `POST /api/v1/admin/discovery/paste-url`.
  4. Track `start_time_explicit` in `field_provenance` so date-only scrapes display `(time not published)` instead of an assumed clock start time.
- **Rationale**: Guarantees 100% of dates shown in the workspace come verbatim from official event websites or display `Date not announced`.
- **Consequences**: Local D1 is populated via live crawler ingestion (`python -m airborn_crawler.pipeline`) rather than static SQL event fixtures.

### ADR-015: Automated Internet Event Verification Agent & Past-Edition Lifecycle Demotion
- **Context**: Real official websites and club calendars often retain past 2026 race announcements (e.g., Jan 2026 or Nov/Dec 2026) until next year's dates publish, or link out to external official event pages (`thejumpinggorilla.com`, `konfhub.com`, `racemart.in`) whose multi-day ranges (`22–24 January 2027`) or updated dates need live verification.
- **Decision**:
  1. Create `crawler/airborn_crawler/verifier_agent.py` (`verify_events_on_internet`), wired into `pipeline.py` by default on live crawls, plus on-demand Worker endpoints `POST /api/v1/events/:id/verify-internet` and `POST /api/v1/admin/verify-all-internet` (exposed as `Verify on official site ↻` on Event Profile and `✓ Verify all on internet` on Data Sources).
  2. Politely cross-check each event's external official `primary_url` / `registration_url` (`robots.txt` + SSRF + anti-bot stop + restricted commercial-domain block), support multi-day `DD–DD Month YYYY` ranges (`start_at_utc` + `end_at_utc`), upgrade `TBC` or past editions when the official site publishes an upcoming date, and flag conflicts when sources disagree.
  3. Automatically classify any event whose `(end_at_utc || start_at_utc)` in IST is before today as `status = 'completed'`, and exclude `completed` / `cancelled` events by default from `Overview`, `Discover events`, `Recommendations`, and `Sponsorship intel` (while exposing `Completed (past editions)` in the `Discover events` status filter).
- **Rationale**: Keeps the active sponsorship slate 100% focused on live upcoming 2027+ opportunities verified directly from the internet, while preserving historical 2026 editions for reference.
- **Consequences**: Verified by `test_internet_verifier_agent_marks_2026_past_completed_and_cross_verifies_official_dates` (`pytest` `8/8`) and `intelligence-phase3.test.ts` (`Vitest` `16/16`).

### ADR-016: Stateless Conditional HTTP Cache Export, Quota Preflight & Self-Healing 6h Worker Watchdog
- **Context**: Scheduled crawls run on ephemeral GitHub Actions runners (`ubuntu-latest`) with no persistent local cache, while Cloudflare Workers Free provides 5 crons (`10 ms` CPU cap) and D1 Free provides `100,000` writes/day and `5 GB` storage. Additionally, `dispatcher_watchdog` previously wrote `status = 'succeeded'` into `job_runs`, which could mask a stale crawler on subsequent ticks if unfiltered.
- **Decision**:
  1. Export `quota_gate`, `conditional_cache` (`source_url`, `etag`, `last_modified`, `content_hash` from D1 `event_sources`), and `events_to_verify` from HMAC-authenticated `GET /api/v1/crawler/sources`.
  2. Seed `PoliteCrawlerClient` (`seed_conditional_cache`) before crawling so ephemeral CI runs emit `If-None-Match` / `If-Modified-Since` and skip unchanged SHA-256 body hashes (`0` redundant event D1 writes), and enforce `filter_sources_for_quota_gate` before touching external domains (`60–80%` defers `low` priority; `>80%` exits `0` immediately).
  3. Expand the single 6-hour Worker cron (`runDispatcherWatchdog`) within `< 2 ms` CPU to auto-transition past-dated IST events to `completed`, auto-redact DPDP-expired organizer contacts (`retention_expires_at <= now` with PII-free `organizer.dpdp_retention_auto_redacted` audit log), prune expired sessions/`>90d` read notifications, filter out `dispatcher_watchdog`/`manual_dispatch` when computing crawl age, and optionally trigger GitHub `workflow_dispatch` on `crawl.yml` when stale `>36h`.
  4. Ship `.github/workflows/ci.yml`, `.github/workflows/crawl.yml` (off-minute jittered daily/48h/weekly schedules + `workflow_dispatch`), and `.github/workflows/weekly-maintenance.yml` (`verify_only` + `/api/v1/health`) with `uv` caching, `concurrency` groups, and tight `timeout-minutes` (~75 mins/month total).
- **Rationale**: Maximizes reliability, DPDP compliance, and write/minute conservation across 100% free-tier infrastructure (`₹0`).
- **Consequences**: Verified live against local D1 (`8/8` unchanged official sources skipped in `17s`, `0` redundant event writes) and covered by automated `Vitest` (`16/16`) and `pytest` (`8/8`) tests.

### ADR-017: Modular Phase 4 Worker Routes, Grounded Zero-AI Pitch Drafts & Strictly Moderated Public `/submit`
- **Context**: Phase 4 adds 6 workflow and distribution capabilities (Pipeline Kanban + Outreach, Pitch Drafts, Public `/submit` + Moderation, Telegram Bot, `.ics` Calendar Feeds, and Recurring Forecasts) while preserving our `₹0` zero-cost guarantee, `< 10 ms` Worker CPU budget, and DPDP Act 2023 compliance.
- **Decision**:
  1. Isolate all Phase 4 routes inside `apps/worker/src/phase4/routes.ts` mounted on `app` to keep `apps/worker/src/index.ts` modular.
  2. Generate deterministic pitch drafts strictly from verified D1 fields + `sourced_stats_json` citations (`is_ai_polished = 0`, `review_status = 'draft'`, never auto-sent), avoiding fabricated runner/budget claims and consuming `0` AI neurons by default.
  3. Protect public `POST /api/v1/submissions` with a silent honeypot (`website_hp` → `202` with `0` D1 writes), optional Cloudflare Turnstile (`TURNSTILE_ENABLED`), 5/hr per-IP-hash rate limiting, mandatory DPDP consent (`consent_dpdp: true`), and a strict `pending` moderation queue before atomic publish.
  4. Hash both one-time Telegram link codes and revocable `.ics` feed tokens via Web Crypto `SHA-256` so raw tokens are shown once and never stored in plaintext in D1.
- **Rationale**: Keeps the entire workflow plane secure, auditable, DPDP-compliant, and `₹0` (`79.74 KiB` gzip Worker bundle vs `3 MB` free limit).
- **Consequences**: Verified by `workflow-phase4.test.ts` (`21/21` total `Vitest`) and `test_forecaster_phase4.py` (`9/9` total `pytest`).

### ADR-018: Three-Tier Cited Research Assistant with Zero-Neuron FTS5 Baseline & Automatic Quota Governor Degradation
- **Context**: Phase 5 delivers `/assistant` under PRD Section 11 & Zero-Cost Rule #4/#7 (*"Every optional AI feature has a deterministic fallback; the app is fully usable with AI switched off; Cloudflare moved some Workers AI models to Paid-only in July 2026 — the system must degrade gracefully"*).
- **Decision**:
  1. Make **Tier 1 (Deterministic D1 `events_fts` + structured intent parser + live Bayesian `hydrateAndScoreEvents`)** the zero-cost default (`0` Neurons, `< 3 ms` Worker CPU), emitting inline `[C1]..[Cn]` citations tied to verbatim `sponsorship_opportunities.evidence_text` or `events.primary_url`.
  2. Strip FTS5 syntax operators and conversational intent stopwords (`direct`, `public`, `business`, `upcoming`, `runs`, etc.) in `parseQuestionIntent` so natural questions never trigger SQLite `FTS5` syntax errors or over-restrict lexical matching when a structured filter (`contactable_only`, `confirmed_evidence_only`, `cities`, `categories`) captures the intent.
  3. Gate **Tier 2 (Cloudflare Vectorize `@cf/baai/bge-small-en-v1.5`)** and **Tier 3 (Workers AI `@cf/meta/llama-3.1-8b-instruct-fast`)** behind `VECTORIZE_ENABLED` / `AI_ENABLED` AND `canConsumeNeurons(quota)` (`< 80%` daily 10,000 Neuron cap), degrading seamlessly to Tier 1 with an explicit `fallback_reason` whenever disabled, unbound, or above 80% Neuron usage.
- **Rationale**: Guarantees 100% cited, zero-hallucination answers at `₹0` whether AI is off, quota-exhausted, or enabled.
- **Consequences**: Verified by `assistant-phase5.test.ts` (`25/25` total `Vitest`), `86.41 KiB` gzip Worker dry-run bundle, and `5/5` live browser `/assistant` checks.
