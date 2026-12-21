# Airborn Event Intelligence — Agent Operating Guide (`AGENT.md`)

*Last updated: 21 December 2026 (IST)*

This file defines how any coding agent or developer operates inside the **AirBorn** repository so work stays aligned with [PRD-v1.1.md](PRD-v1.1.md), user preferences, and verified guardrails.

---

## 1. Repository Layout

| Path | Purpose | Runtime / Stack |
| :--- | :--- | :--- |
| `packages/shared/` | Shared Zod schemas, API types, quota thresholds, scoring weights, constants | TypeScript (`@airborn/shared`) |
| `apps/worker/` | Cloudflare Worker API, auth, Quota Governor, HMAC `/ingest`, read-cached scoring, Phase 3 feedback/recommendations/sponsorship/organizers & DPDP redaction, Phase 4 Pipeline/Pitch/Submit/Telegram/`.ics`/Forecasts, Phase 5 Tiered Cited Research Assistant, cron watchdog, D1 migrations & seeds | TypeScript + Hono + D1 + Web Crypto (`@airborn/worker`) |
| `apps/web/` | Editorial React + Vite + Tailwind v4 installable PWA (Light & Dark themes: Overview, Discover, Event Profile, Sponsorship & Organizers/DPDP, Pipeline, Research Assistant, Submissions, Public `/submit`, Sources, Settings) | React 19 + Vite 6 + Tailwind v4 (`@airborn/web`) |
| `crawler/` | Scheduled Python 3.12 crawl plane (governance, `robots.txt`, RSS/Sitemap/JSON-LD/HTML connectors, India normaliser, `rapidfuzz` dedupe, **Internet Verification Agent** `verifier_agent.py`, HMAC signer) | Python 3.12 via `uv` |
| `.github/workflows/` | Free-tier GitHub Actions pipelines (`ci.yml`, `crawl.yml` daily/48h/weekly + `workflow_dispatch`, `weekly-maintenance.yml`) | GitHub Actions (`ubuntu-latest`, cached `npm` & `uv`) |
| `docs/` | Living specs, governance, QA ledger, and agent continuity docs (`AGENT.md`, `MEMORY.md`, `DECISIONS.md`, `WORKFLOW.md`, `QA_AND_CHANGELOG.md`, `PRD-v1.1.md`, `SOURCE_AUDIT.md`, `LEGAL_DPDP.md`) | Markdown |

---

## 2. Mandatory Non-Negotiables (PRD v1.1)

1. **₹0 Zero-Cost Rule**: Never add paid APIs, paid SaaS dependencies, credit-card-gated services (e.g., R2 in V1), or external servers. Optional AI/Vectorize features must remain disabled by default with deterministic fallbacks.
2. **10 ms Worker CPU Budget**: Heavy parsing, fuzzy deduplication, and forecasting belong exclusively in `crawler/`. Worker code uses native Web Crypto (`crypto.subtle`) and light D1 queries only.
3. **Fail-Closed Source Governance**: A crawler connector may only fetch a source when `permission_status = 'approved'` AND `is_enabled = 1` in `source_registry`. Commercial listing platforms (BookMyShow, AllEvents, Townscript, District) stay `candidate_only` (`is_enabled = 0`) until ToS clearance is documented.
4. **Never Fabricate Data or Assume Dates**: Unknown dates, start times, venues, contacts, and sponsorship tiers MUST remain `null` / `no_information`. **Never assume, extrapolate, or seed fictional event dates** — dates must be scraped verbatim from official websites/feeds with explicit Day + Month + 4-digit Year (`REQUIRE_PARTS=['day','month','year']`), or left `null` (`Date not announced`) when a page says `TBC` / `Date to be announced` or omits any part. Never display an assumed clock start time when only a calendar date is published. Never use bare keywords as sponsorship proof or render static placeholder charts.
5. **DPDP Act 2023 Compliance**: Collect public business sponsorship contacts only (no personal social profiles or webmail), retain source URL attribution on every fact, apply retention expiry, and never commit personal-data exports or secrets (`.dev.vars`, `.env`, `.wrangler/`, `exports/`).
6. **Read-Cached Scoring**: Compute deterministic scores (`Overall = 0.6 × R + 0.4 × S`, separate `Q` and `Confidence C`) on read and persist to `event_scores` **only** when `inputs_hash` changes.
7. **V1 Feature Completeness (Phases 0–5 Complete)**: All 5 PRD phases are complete and verified. Keep optional AI/Vectorize/Telegram/Turnstile flags disabled by default (`"false"`) until production Cloudflare credentials are configured.

---

## 3. Quick Command Reference (Windows PowerShell 5.1)

Use `;` (not `&&` or `||`) in Windows PowerShell 5.1 and check `$LASTEXITCODE`.

```powershell
# Move to repo root
Set-Location "C:\Users\deven\OneDrive\Desktop\AirBorn"

# Local D1 migrations & seed
npm run db:migrate
npm run db:seed
npm run db:setup

# Run local Worker (127.0.0.1:8787) + Vite PWA (localhost:5173)
# NOTE: Only start when actively testing; stop when done per user preference.
npm run dev

# Full typecheck + Vite PWA production build
npm run build

# Worker Vitest suite (CPU benchmark + Phases 1–5 = 25 tests)
npm test

# Python 3.12 crawler, Verifier & Forecaster pytest suite (9 tests)
Set-Location "C:\Users\deven\OneDrive\Desktop\AirBorn\crawler"; uv run --python 3.12 pytest

# Cloudflare Worker bundle dry-run
Set-Location "C:\Users\deven\OneDrive\Desktop\AirBorn\apps\worker"; npx wrangler deploy --dry-run --outdir=.wrangler/dry-run
```

---

## 4. Mandatory Documentation Maintenance Rule

After **every** feature change, bugfix, UI restyle, edge-case hardening, or phase checkpoint, update all applicable living docs in `docs/`:

- **`docs/QA_AND_CHANGELOG.md`**: Test scoreboard, new/resolved failures (`FAIL-*`), hardened edge cases (`EDGE-*`), test case catalog, and chronological changelog entry.
- **`docs/MEMORY.md`**: Updated project status, active UI/theme/data facts, user preferences, and environment notes.
- **`docs/DECISIONS.md`**: Add a new `ADR-###` entry for any architectural, tooling, schema, or UX decision.
- **`docs/WORKFLOW.md`**: Keep SOPs, verification commands, and checkpoint rules current whenever scripts or workflows change.
