# Airborn Event Intelligence — Development & Verification Workflow (`WORKFLOW.md`)

*Standard Operating Procedure for building, verifying, documenting, and checkpointing every phase.*  
*Last updated: 21 December 2026 (IST)*

---

## 1. Phase Execution Loop (Option A — Checkpoint Per Phase)

1. **Plan & Scope Check**: Confirm the requested phase scope against [PRD-v1.1.md](PRD-v1.1.md) and [MEMORY.md](MEMORY.md). Do not jump ahead into the next phase without explicit approval.
2. **Implement**:
   - Update shared schemas/constants first (`packages/shared/src/`).
   - Add additive numbered D1 migrations if needed (`apps/worker/migrations/`).
   - Implement Worker API/logic (`apps/worker/src/`) or Python crawler modules (`crawler/airborn_crawler/`).
   - Update React PWA UI (`apps/web/src/`) using semantic `var(--ab-*)` theme tokens so both **Light** and **Dark** modes stay consistent.
3. **Add / Update Tests**:
   - Worker tests in `apps/worker/test/` (include `rows_read`, RBAC/CSRF, SSRF, idempotency, and quota-governor assertions where relevant).
   - Crawler tests in `crawler/tests/`.
4. **Run Verification Suite** (Windows PowerShell 5.1):
   - Check for forbidden leftover refs (e.g., temporary Figma URLs, removed assets).
   - `npm run build` (`@airborn/shared` typecheck + `@airborn/web` `tsc --noEmit && vite build` + `@airborn/worker` typecheck).
   - `npm test` (Worker `Vitest` suite).
   - `Set-Location crawler; uv run --python 3.12 pytest` (Python 3.12 crawler suite).
   - `Set-Location apps/worker; npx wrangler deploy --dry-run --outdir=.wrangler/dry-run` (Cloudflare Worker bundle validation).
5. **Interactive UI Check (when actively previewing)**:
   - Start `npm run dev` temporarily only when running visual/browser checks.
   - Verify affected routes in both Light and Dark mode, with zero console errors and zero unexpected 4xx/5xx responses.
   - **Stop `npm run dev` when done** unless the user asks to leave it running.
6. **Update Living Docs** (required before finishing any task):
   - [QA_AND_CHANGELOG.md](QA_AND_CHANGELOG.md): test scoreboard, failures (`FAIL-*`), edge cases (`EDGE-*`), test case catalog, chronological changelog.
   - [MEMORY.md](MEMORY.md): current phase status, user preferences, environment quirks, open items.
   - [DECISIONS.md](DECISIONS.md): new `ADR-###` entries for notable design/architectural choices.
   - [WORKFLOW.md](WORKFLOW.md): adjust SOP steps or commands if tooling changes.
7. **Checkpoint & Wait**: Present concise summary of changes, verification outputs, and open items, then pause for user confirmation before the next phase.

---

## 2. Local Database Procedure (Wrangler D1)

```powershell
# Apply all migrations locally
Set-Location "C:\Users\deven\OneDrive\Desktop\AirBorn"
npm run db:migrate

# Seed allowlist users, real official source_registry & preferences (ZERO synthetic events/dates)
npm run db:seed

# Or run both together
npm run db:setup
```

To reset local D1 cleanly during development: remove `apps/worker/.wrangler/state/v3/d1`, run `npm run db:setup`, start `npm run dev`, and run the live Python crawler below to ingest real scraped official events.

---

## 3. Local Crawler & Signed Ingest Procedure

```powershell
# Run crawler test suite
Set-Location "C:\Users\deven\OneDrive\Desktop\AirBorn\crawler"
uv run --python 3.12 pytest

# Dry-run deterministic fixture crawl (prints signed JSON payload without POSTing)
uv run --python 3.12 python -m airborn_crawler.pipeline --demo-fixtures --dry-run

# Scrape live governance-approved official sources, seed conditional ETag/hash cache from Worker, & post signed batch
uv run --python 3.12 python -m airborn_crawler.pipeline --worker-url http://127.0.0.1:8787 --run-type crawl_daily

# Force full uncached re-parse & official-site verification (e.g. weekly sponsorship audit)
uv run --python 3.12 python -m airborn_crawler.pipeline --worker-url http://127.0.0.1:8787 --run-type sponsorship_weekly --ignore-conditional-cache

# Re-verify existing upcoming & TBC D1 events directly against their official websites without crawling feeds
uv run --python 3.12 python -m airborn_crawler.pipeline --worker-url http://127.0.0.1:8787 --run-type verify_only

# Or post offline deterministic fixture batch
uv run --python 3.12 python -m airborn_crawler.pipeline --demo-fixtures --worker-url http://127.0.0.1:8787
```

---

## 4. UI Asset & Theme Rules

- **Icons & Favicons**: Generated from `apps/web/public/assets/airborn-logo.png` into `favicon.png` (64×64), `apple-touch-icon.png` (180×180), `icon-192.png` (192×192), `icon-512.png` (512×512), and `icon.svg`. Bump `CACHE_NAME` in `apps/web/public/sw.js` whenever cached shell assets change.
- **Colors**: Use `var(--ab-*)` tokens defined in `apps/web/src/index.css` (`:root` for light, `.dark` for dark). Never commit temporary `figma.com/api/mcp/asset/...` URLs.
- **Honest Visualizations**: Never display hardcoded/illustrative charts as live metrics.

---

## 5. Phase Status Checklist (Option A Cadence)

- [x] **Phase 0**: PRD baseline, source audit, DPDP governance docs.
- [x] **Phase 1**: Monorepo foundation, D1 schema (26 tables + FTS5), auth/RBAC/CSRF, Quota Governor, HMAC `/ingest`, read-cached scoring, shell UI.
- [x] **Phase 2**: Python 3.12 connectors, India IST normaliser, `rapidfuzz` dedupe & conflict tracking, live QA audit & hardening, manual URL & source registration.
- [x] **UI Polish**: Figma editorial restyle (`BFbaqiYW4xt3msg7wIX45Z`), placeholder chart removal, official `AIRBORN` logo icons, semantic Light/Dark theme (`--ab-*`).
- [x] **Phase 3**: Intelligence — Bayesian shrinkage learning (`0.3×` category dampening), dynamic `scoring_weights` + onboarding seed, `SponsorshipPage.tsx` (12 types / 4 classes / CSV export / Verify & Reject), Organizers & DPDP directory + PII-free Admin redaction, Zero-Assumed-Dates + Internet Verification Agent, and Free-Tier Automation (`.github/workflows/ci.yml`, `crawl.yml`, `weekly-maintenance.yml`, stateless conditional HTTP caching, Quota Preflight, 6h self-healing watchdog; `16/16` Vitest + `8/8` `pytest`).
- [x] **Phase 4**: Sponsorship Pipeline Kanban + Outreach Logs, Grounded Pitch Drafts (human-reviewed, never auto-sent), Public Organizer `/submit` portal + Staff Moderation Queue, Free Telegram Bot alerts & webhook, Revocable `.ics` calendar feeds, and Recurring Event `Forecast (inferred)` engine (`21/21` Vitest + `9/9` `pytest`).
- [x] **Phase 5**: Tiered cited Research Assistant — Tier 1 deterministic D1 `FTS5` + SQL citations (`0` Neurons default), optional Tier 2 Vectorize semantic recall + Tier 3 Workers AI cited synthesis, automatic `>80%` Quota Governor neuron fallback, and editorial Light/Dark `AssistantPage.tsx` (`25/25` Vitest + `9/9` `pytest`).
