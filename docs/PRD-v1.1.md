# Airborn Event Intelligence — PRD v1.1

*Revised from v1.0 · Verified against current vendor docs on 11 December 2026 · Target: ₹0 to build, ₹0 to run, premium-grade experience*

## 1. Summary

Airborn Event Intelligence is a web platform that discovers sports and fitness events in Nashik, Mumbai and Pune, finds sponsorship and partnership opportunities, ranks them against Airborn's preferences, and helps the team act on them. It is built entirely on free infrastructure and open-source software. No paid API, subscription, card on file or paid licence is needed for any core function.

Three questions it answers:
1. What sporting and fitness events are happening?
2. Which of them offer a real sponsorship or partnership opportunity?
3. Which are worth Airborn's attention now, and why?

### 1.1 What changed from v1.0

| Area | v1.0 | v1.1 | Why |
| :--- | :--- | :--- | :--- |
| **Crawling** | Worker cron jobs | Scheduled GitHub Actions crawler + signed `/ingest` endpoint | Workers Free allows only 10 ms CPU per invocation, including cron |
| **Auth** | Password hashing in Worker | Google/GitHub OAuth with email allowlist | Password hashing likely exceeds 10 ms; storing no passwords is safer |
| **Files** | R2 | None in V1 | R2 may require a payment method on first use |
| **Scheduling** | Seven cron jobs | One dispatcher cron (limit is five per account) | Free account limit |
| **Scoring** | Recomputed on write | Computed on read, cached, with a separate confidence value | Protects the daily write budget; avoids double-counting |
| **Retrieval** | FTS5 only | FTS5 default, optional semantic search and AI summaries | Premium feel with a deterministic fallback |
| **Alerts** | Dashboard only | Telegram bot, calendar feeds, weekly digest, PWA | Free and no email provider needed |
| **New** | — | Recurring-event forecasting, organizer submit form, pipeline board, pitch drafts, WhatsApp click-to-chat links, quota governor | Premium-grade features at ₹0 |

---

## 2. Users, scope and categories

- **Users**: 2–5 Airborn staff. Roles: **Admin** (users, preferences, sources, settings), **Planner** (review, feedback, pipeline), **Viewer** (read-only).
- **Brand focus**: fitness and sports community. Prioritise running, trail, endurance, functional fitness (e.g. HYROX), cycling, outdoor sport, and events with apparel, merchandise or community visibility value. All preferences are configurable without code changes.
- **Cities**: Nashik, Mumbai, Pune at launch. Cities are configuration, not code.
- **Categories**: Running, Trail running, Functional fitness, Fitness, Cycling, Endurance (triathlon, obstacle racing), Community, Other.
- **Out of scope for V1**: paid search or LLM APIs, paid scraping, Instagram/Facebook/LinkedIn scraping or login-based collection, automated outreach or negotiation, payments, attendance prediction, Kubernetes, always-on servers, the WhatsApp Business API.

---

## 3. Zero-cost rules (mandatory)

1. No paid API, LLM, search, scraping, database, hosting, email, vector database, monitoring or licence.
2. No credit card required to operate. If a service demands one on signup, that service is excluded from V1.
3. Use `workers.dev`; buy no domain; never click an upgrade prompt.
4. Every optional AI feature has a deterministic fallback; the app is fully usable with AI switched off.
5. Every connector and every optional service can be disabled independently without breaking the rest.
6. Free tiers fail closed (requests stop instead of being billed). The real risk is exhausting a daily quota and degrading the app, so a **quota governor** (section 14) is mandatory.
7. Free quotas can change. Cloudflare moved some Workers AI models to Paid-only in July 2026, for example. The system must degrade gracefully, and quotas are re-checked at the start of every phase.

---

## 4. Architecture

Two planes, one database.

- **Crawl plane (GitHub Actions, scheduled)**: Python 3.12 job with no 10 ms limit. It fetches, extracts, normalises, deduplicates, scores and posts finished batches to the Worker.
- **Serve plane (Cloudflare Worker + D1)**: UI, API, auth, feedback, retrieval, alerts, quota governor. It does only light work per request.

| Layer | Choice | Cost |
| :--- | :--- | :--- |
| **Frontend** | React + Vite + TypeScript + Tailwind, installable PWA | ₹0 |
| **API** | Cloudflare Worker (TypeScript) | ₹0 |
| **Database** | Cloudflare D1 (source of truth) | ₹0 |
| **Crawler** | GitHub Actions: Python, httpx, selectolax, extruct (JSON-LD), feedparser, dateparser, rapidfuzz, Playwright (whitelisted JS sources only) | ₹0 |
| **Scheduler** | One Worker dispatcher cron + GitHub Actions `schedule` + manual dispatch | ₹0 |
| **Auth** | OAuth (Google or GitHub) + email allowlist | ₹0 |
| **Retrieval** | D1 FTS5 + metadata filters (default) | ₹0 |
| **Optional AI** | Workers AI + Vectorize within free allowances | ₹0 |
| **Alerts** | Telegram Bot API, `.ics` feeds, optional Web Push | ₹0 |
| **Anti-abuse** | Cloudflare Turnstile on the public submit form | ₹0 |
| **Backups** | D1 Time Travel + weekly export job | ₹0 |
| **CI/CD, tests** | GitHub Actions, Vitest, pytest, Playwright | ₹0 |

Excluded from V1: R2, Kubernetes, Redis, VPS, external vector DBs, separately hosted Python servers.

---

## 5. Verified free-tier budget

| Resource | Free allowance (checked 11 Dec 2026) | How we use it |
| :--- | :--- | :--- |
| **Workers requests** | 100,000/day | Dashboard, API, bot webhook |
| **Worker CPU** | 10 ms per invocation, also for cron | Light work only; heavy work in the crawler |
| **Subrequests** | 50 per invocation | Never fan out from a Worker |
| **Cron triggers** | 5 per account | One dispatcher |
| **D1 rows read** | 5 million/day | Index every hot query; check `rows_read` in tests |
| **D1 rows written** | 100,000/day | Governed; indexes and FTS add rows per write |
| **D1 storage** | 5 GB total | Store extracted text, not raw HTML |
| **Workers AI** | 10,000 Neurons/day; hard stop beyond | Optional summaries and embeddings |
| **Vectorize** | 30M queried dimensions/month, 5M stored dimensions | About 13,000 vectors at 384 dims or 6,500 at 768 |
| **Queues** | 10,000 operations/day, 24 h retention | Not needed in V1 |
| **Workers Logs** | 3-day retention | Audit logs live in D1 instead |

---

## 6. Data model

Carry over all v1.0 tables (`users`, `events`, `event_categories`, `event_sources`, `organizers`, `event_organizers`, `event_feedback`, `preferences`, `event_scores`, `sponsorship_opportunities`, `outreach_records`, `event_documents`, `discovery_runs`, `audit_logs`, `notifications`, `sessions`) and add:
- `event_clusters`: canonical event plus linked duplicate source records.
- `event_series`: recurring-event groups with edition history.
- `source_registry`: URL pattern, method, ToS/robots audit result, permission status, crawl interval, owner, last success.
- `job_runs`: crawler and dispatcher runs with counts and errors.
- `quota_ledger`: daily reads, writes, Neurons and Telegram sends.
- `submissions`: organizer-submitted events awaiting moderation.
- `telegram_links`, `calendar_tokens`: per-user, revocable.
- `pipeline_items`: sponsorship pipeline stage, owner, next action, notes.
- `pitch_drafts`: generated outreach drafts linked to outreach records.

**Rules**: UTC storage, IST display; soft delete; source attribution on every fact; unknown values stay null; **never fabricate**. Add an index only for a query that needs it, because every index multiplies write cost. Store history as diffs, not full snapshots.

---

## 7. Event discovery

- **Method order**: RSS/Atom → sitemaps → Schema.org Event JSON-LD → public HTML → Playwright for whitelisted JavaScript-rendered pages → organizer submissions and manually pasted URLs.
- **Source governance**:
  - Read the site's terms and `robots.txt`, then record the result in `source_registry` with a permission status.
  - Listing platforms (BookMyShow, AllEvents, Townscript, District and similar) are *candidates only*. None is enabled until its terms permit it. Prefer organizer sites, club sites, public feeds and submissions.
  - Respect `robots.txt`, use an identifying `User-Agent`, wait at least 2–5 seconds per domain, send conditional requests (`ETag`, `Last-Modified`), skip unchanged content hashes.
  - Never bypass logins, CAPTCHAs, paywalls or technical blocks. No login-based social scraping.
- **Crawler output**: JSON batches signed with HMAC-SHA256 and sent to `POST /api/v1/ingest` with an idempotency key.
- **Schedule**: new-event discovery daily; event page refresh every 48 hours; registration-deadline check daily; sponsorship refresh and organizer research weekly.

---

## 8–14. Intelligence, Scoring, Forecasting, Assistant, Action Layer & Quota Governor

- **Normalisation & Dedupe**: India defaults (`DD/MM`, IST), city + date-window blocking, fuzzy match (`rapidfuzz`), field-level provenance in `event_clusters`, conflicting values flagged and shown from both sources.
- **Sponsorship Intelligence**: 12 opportunity types; 4 distinct evidence classes (`confirmed_availability`, `potential_opportunity`, `historical_sponsorship_evidence`, `no_information`). A keyword is never proof.
- **Pipeline Board**: `Identified → Researching → Contacted → In talks → Proposal sent → Won / Lost / Not now`.
- **Scoring**:
  - `Relevance R` (planner interest 30 · brand fit 25 · audience relevance 20 · location 15 · organizer credibility 10)
  - `Sponsorship S` (evidence strength 40 · opportunity-type fit 25 · contactability 20 · timing vs lead time 15)
  - `Event quality Q` (completeness, number of sources, freshness, verification status)
  - `Overall = 0.6 × R + 0.4 × S`
  - `Confidence C` (share of features backed by real data weighted by source reliability; high-priority + low-confidence = `Needs verification`)
  - Priority bands: `P1` 75–100 · `P2` 55–74 · `P3` 30–54 · `P4` 0–29.
  - Shrinkage learning: `(50·k + Σ signals) / (k + n)` with `k = 5`, plus time decay.
- **Forecasting**: Group into `event_series`; 2 editions = `medium`, 3+ = `high`; always labelled **`Forecast (inferred)`**.
- **Research Assistant**: Tier 1 Deterministic FTS5 (default) → Tier 2 Semantic Vectorize (optional) → Tier 3 Workers AI summary (optional).
- **Quota Governor**: `<60%` normal; `60–80%` defer low-priority sources & non-urgent alerts; `>80%` stop crawler, reserve 20% for user actions and P1 alerts until `00:00 UTC`.

---

## 15–23. Security, Legal, API, Pages, Testing & Roadmap

- **Security**: OAuth + email allowlist; HttpOnly/Secure/SameSite cookies; CSRF; RBAC; rate limiting; request IDs; HMAC `/ingest`; SSRF guard; XSS escaping; parameterised SQL; D1 audit logs; `<10 ms` OAuth CPU benchmark.
- **Legal**: DPDP Act 2023 compliance (business contact details only, stated purpose, correction/deletion process, retention limits).
- **Pages**: Dashboard · Discover Events · Event Details · Sponsorship Opportunities · Pipeline Board · Research Assistant · Preferences · Data Sources · Submissions · Admin · Public Submit & Legal pages.
