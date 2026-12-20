# Airborn Event Intelligence (PRD v1.1)

Zero-cost sports & fitness event discovery, sponsorship intelligence, and partnership pipeline platform for **Nashik, Mumbai, and Pune** (cities & categories are database configuration, not hardcoded logic).

## Architecture (`₹0` Free-Tier Stack)

- **Serve Plane (`apps/worker` + `apps/web`)**: Cloudflare Worker (TypeScript + Hono + native Web Crypto + single 6-hour watchdog/DPDP/lifecycle cron) + Cloudflare D1 (26 tables + `events_fts` FTS5) + Editorial React 19 / Vite 6 / Tailwind v4 installable PWA with Light & Dark themes.
- **Crawl & Verification Plane (`crawler/` + `.github/workflows/`)**: Scheduled GitHub Actions Python 3.12 pipeline (`uv`, `httpx`, `selectolax`, `extruct`, `feedparser`, `dateparser`, `rapidfuzz`) + **Internet Verification Agent** (`verifier_agent.py`) with Quota Governor preflight, stateless conditional `ETag`/SHA-256 caching, strict zero-assumed-dates rules, and HMAC-SHA256 signed `POST /api/v1/ingest`.
- **Shared Schemas (`packages/shared`)**: End-to-end Zod schemas, Quota Governor thresholds (`60%` / `80%`), configurable scoring weights, Bayesian feedback weights, and domain types.

## Local Quickstart

```powershell
# 1. Install Node workspace dependencies & copy local Worker dev secrets
npm install
Copy-Item apps/worker/.dev.vars.example apps/worker/.dev.vars

# 2. Apply local Cloudflare D1 migrations and seed allowlist staff + official source registry
npm run db:setup

# 3. Start Worker API (http://127.0.0.1:8787) + React PWA (http://localhost:5173)
npm run dev

# 4. Scrape live governance-approved official Maharashtra sources & verify on internet
Set-Location crawler; uv run --python 3.12 python -m airborn_crawler.pipeline --worker-url http://127.0.0.1:8787

# 5. Run automated verification suites (16 Vitest + 8 Python pytest)
Set-Location ..; npm run build; npm test
Set-Location crawler; uv run --python 3.12 pytest
```

## GitHub Actions Free Automation Secrets

To enable scheduled cloud crawls in `.github/workflows/crawl.yml` and `.github/workflows/weekly-maintenance.yml`, configure two GitHub Repository Secrets once your Cloudflare Worker is deployed:

- `AIRBORN_WORKER_URL`: Deployed Cloudflare Worker base URL (e.g. `https://airborn-event-intelligence.<subdomain>.workers.dev`)
- `INGEST_HMAC_SECRET`: Matching 32+ byte secret set via `wrangler secret put INGEST_HMAC_SECRET`

## Documentation

- [AGENT.md](docs/AGENT.md) — Agent operating guide, rules & quick commands
- [MEMORY.md](docs/MEMORY.md) — Persistent project state, preferences & environment notes
- [DECISIONS.md](docs/DECISIONS.md) — Architecture & design decision log (ADRs)
- [WORKFLOW.md](docs/WORKFLOW.md) — Phase execution, DB, crawler & verification SOPs
- [QA_AND_CHANGELOG.md](docs/QA_AND_CHANGELOG.md) — Test cases, edge cases, failures/successes & changelog
- [PRD v1.1](docs/PRD-v1.1.md)
- [Phase 0 Source Audit & Free-Tier Quotas](docs/SOURCE_AUDIT.md)
- [DPDP Act 2023 & Legal Controls](docs/LEGAL_DPDP.md)
