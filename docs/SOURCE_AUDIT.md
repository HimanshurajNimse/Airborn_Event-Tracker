# Phase 0 — Source Registry, Terms/Robots Audit & Quota Verification

*Last audited: 19 December 2026 · Policy: Fail-closed governance (`permission_status = 'approved'` AND `is_enabled = 1` required before crawler fetches any URL); zero assumed dates — every event date is scraped verbatim from official websites or stored as `NULL` (`Date not announced`).*

## 1. Governance Policy

Every discovery source in `source_registry` must pass three checks before activation:
1. **Terms of Service (ToS) Review**: Public access without automated-access prohibition for event metadata indexing, or explicit public feed (RSS/Atom/Sitemap/JSON-LD) / direct organizer submission.
2. **`robots.txt` Audit**: Crawler respects `User-agent: *` and `User-agent: AirbornEventBot/1.1` rules, `Crawl-delay`, and `Disallow` directives on every run.
3. **Politeness Contract**: Minimum `2–5 seconds` delay per domain, conditional HTTP headers (`If-None-Match` / `If-Modified-Since`), content-hash deduplication, and zero login/CAPTCHA/paywall bypass.

---

## 2. Candidate & Approved Source Registry Matrix

### A. Approved Initial Sources (`permission_status = 'approved'`)

These sources use public structured feeds, official athletics calendars, club calendars, or direct inbound organizer submissions:

| Source ID | Name | Cities | Method | Rate Limit | Audit Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `src_inbound_submissions` | Airborn Organizer Submit Portal | Nashik, Mumbai, Pune | `submission` | N/A | Inbound first-party organizer form with explicit DPDP consent & Turnstile anti-abuse. |
| `src_procam_tata_mumbai` | Tata Mumbai Marathon — Procam Official Site (`tatamumbaimarathon.procam.in`) | Mumbai | `html` | 3s | `robots.txt` verified `User-agent: * / Allow: /`; official race date & sponsor tiers scraped directly. |
| `src_lokmat_mahamarathon` | Lokmat MahaMarathon — Official Circuit (`mahamarathon.com`) | Nashik, Mumbai, Pune | `html` | 3s | `robots.txt` verified `User-agent: *` (only `/wordfence_bkp/` disallowed); chapter flipcards scraped for exact Nashik, Pune & Mumbai dates. |
| `src_pune_runners_club` | PuneRunners Club — Official Upcoming Slate (`punerunners.com`) | Pune | `html` | 3s | `robots.txt` explicitly states `"Public pages are open; the CMS is not"` (`Allow: /`); upcoming Pune races & `"Partner with us"` callout scraped. |
| `src_pune_runners_races` | PuneRunners Club — Race Calendar (`punerunners.com/races/`) | Nashik, Mumbai, Pune | `html` | 3s | `Allow: /`; verified Maharashtra race dates scraped and `TBC` races kept `start_at_utc = NULL`. |
| `src_nashik_mvp_marathon` | Nashik MVP Marathon — Official Site (`nashikmvpmarathon.org`) | Nashik | `html` | 3s | `Allow: /` on root landing page (`Disallow: /marathon/, /marathon2026/`); official race date & `marathon@mvp.edu.in` desk scraped. |
| `src_jg_trimbak_ultra` | The Trimbak Ultra (Nashik) — Jumping Gorilla Official Site (`thejumpinggorilla.com`) | Nashik | `html` | 3s | `robots.txt` verified `User-agent: *` (only `/wp-admin/` & cart disallowed); multi-day `27–28 November 2027` Trimbakeshwar trail ultra date scraped. |
| `src_jg_satmal_ultra` | Satmal Fortline Mountain Trail Ultra (Nashik) — Official Site (`thejumpinggorilla.com`) | Nashik | `html` | 3s | `robots.txt` verified `User-agent: *`; multi-day `18–19 September 2027` Nashik mountain trail ultra date scraped. |
| `src_jg_mawla_ghaati` | The Great Mawla Ghaati Ultra (Pune) — Official Site (`thejumpinggorilla.com`) | Pune | `html` | 3s | `robots.txt` verified `User-agent: *`; multi-day `17–20 June 2027` Pune Sahyadri mountain ultra date scraped. |

### B. Candidate-Only Listing Platforms (`permission_status = 'candidate_only'`, `is_enabled = 0`)

Per PRD Section 7, multi-organizer commercial ticketing/listing platforms are **strictly disabled by default** until written permission, public API access, or verified ToS clearance is documented by an Admin + legal reviewer:

| Source ID | Platform | Method | Default State | Reason Disabled |
| :--- | :--- | :--- | :--- | :--- |
| `src_cand_bookmyshow` | BookMyShow Sports & Fitness | `html` | **Disabled (`candidate_only`)** | Platform ToS restricts automated scraping; keep disabled unless official feed/partner permission obtained. |
| `src_cand_allevents` | AllEvents.in (Mumbai/Pune/Nashik) | `json_ld` | **Disabled (`candidate_only`)** | Commercial aggregator; requires explicit ToS/API terms verification before enabling. |
| `src_cand_townscript` | Townscript Marathons & Cycling | `json_ld` | **Disabled (`candidate_only`)** | Ticketing platform; prefer crawling the underlying race organizer's own domain directly. |
| `src_cand_district` | District Events | `playwright_whitelisted` | **Disabled (`candidate_only`)** | JS-heavy commercial listing platform; ToS restricts automated extraction. |

---

## 3. Verified Free-Tier Quotas & Phase 0 Open-Item Checklist

| Resource / Item | Verified Limit / Design Gate | Implementation Enforcement |
| :--- | :--- | :--- |
| **Cloudflare Workers Free** | 100,000 req/day · **10 ms CPU/invocation** · 50 subrequests · max 5 crons | Single Worker cron (`0 */6 * * *`); Web Crypto HMAC & OAuth benchmarked `< 2 ms` CPU in Vitest; `quota_ledger` tracks `workers_requests`. |
| **Cloudflare D1 Free** | 5,000,000 rows read/day · **100,000 rows written/day** · 5 GB storage | `QuotaGovernor` enforces 60% (`60,000` writes) low-priority deferral and 80% (`80,000` writes) crawler cutoff, reserving 20,000 writes/day for staff UI & P1 alerts. |
| **Cloudflare Workers AI** | 10,000 Neurons/day hard cap; model availability subject to change | `AI_ENABLED=false` by default; configurable model slug via env; auto-falls back to Tier 1 deterministic FTS5 when off or Neurons ≥ 80%. |
| **Cloudflare Vectorize** | 30M queried dims/mo · 5M stored dims | `VECTORIZE_ENABLED=false` by default; 12-month event pruning keeps vector count well below 13,000 (384-dim). |
| **Cloudflare Turnstile** | Free widget tier (up to 1M assessments/mo, no credit card) | Protects `/submit` alongside deterministic honeypot field + IP-hash rate limit when `TURNSTILE_SECRET_KEY` is unset locally. |
| **GitHub Actions Minutes** | Public repo: free (60-day inactivity pause); Private Free: 2,000 mins/mo | Crawler budgeted ≤ 15 min/day (~450 min/mo); 6-hour Worker watchdog detects >36h staleness and alerts Admins. |
