-- Airborn Event Intelligence (PRD v1.1) — Complete D1 Schema
-- Rules: UTC timestamps (ISO-8601), soft deletes (deleted_at), source attribution on facts,
-- unknown values stay NULL (never fabricated), minimal write-amplification indexes.

PRAGMA foreign_keys = ON;

-- 1. users (Email allowlist + RBAC: admin | planner | viewer; zero stored passwords)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin', 'planner', 'viewer')),
  is_allowlisted INTEGER NOT NULL DEFAULT 1 CHECK (is_allowlisted IN (0, 1)),
  oauth_provider TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- 2. sessions (HttpOnly session tokens stored hashed + per-session CSRF token)
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip_hash TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

-- 3. source_registry (Governance gate before any crawler connector runs)
CREATE TABLE IF NOT EXISTS source_registry (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url_pattern TEXT NOT NULL,
  base_url TEXT NOT NULL,
  cities_json TEXT NOT NULL DEFAULT '[]',
  discovery_method TEXT NOT NULL CHECK (
    discovery_method IN ('rss', 'sitemap', 'json_ld', 'html', 'playwright_whitelisted', 'submission')
  ),
  tos_audit_result TEXT NOT NULL,
  robots_audit_result TEXT NOT NULL,
  permission_status TEXT NOT NULL CHECK (
    permission_status IN ('approved', 'candidate_only', 'restricted', 'disabled')
  ),
  is_enabled INTEGER NOT NULL DEFAULT 0 CHECK (is_enabled IN (0, 1)),
  priority_tier TEXT NOT NULL DEFAULT 'high' CHECK (priority_tier IN ('high', 'low')),
  crawl_interval_hours INTEGER NOT NULL DEFAULT 24,
  rate_limit_seconds INTEGER NOT NULL DEFAULT 3,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  paused_reason TEXT,
  backoff_until_utc TEXT,
  last_success_at TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 4. organizers (DPDP Act 2023 aligned: public business contacts only + retention expiry)
CREATE TABLE IF NOT EXISTS organizers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  website_url TEXT,
  public_business_email TEXT,
  public_business_phone TEXT,
  phone_source_url TEXT,
  phone_permitted_whatsapp INTEGER NOT NULL DEFAULT 0 CHECK (phone_permitted_whatsapp IN (0, 1)),
  city TEXT,
  credibility_score REAL,
  notes TEXT,
  retention_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- 5. event_clusters (Canonical deduplicated event group + field conflict metadata)
CREATE TABLE IF NOT EXISTS event_clusters (
  id TEXT PRIMARY KEY,
  canonical_event_id TEXT,
  match_confidence REAL NOT NULL DEFAULT 100,
  duplicate_count INTEGER NOT NULL DEFAULT 1,
  conflict_fields_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 6. event_series (Recurring-event grouping & edition history for forecasting)
CREATE TABLE IF NOT EXISTS event_series (
  id TEXT PRIMARY KEY,
  organizer_id TEXT REFERENCES organizers(id) ON DELETE SET NULL,
  series_name TEXT NOT NULL,
  normalized_stem TEXT NOT NULL,
  city TEXT NOT NULL,
  typical_month INTEGER CHECK (typical_month BETWEEN 1 AND 12),
  edition_count INTEGER NOT NULL DEFAULT 1,
  edition_history_json TEXT NOT NULL DEFAULT '[]',
  typical_reg_lead_days INTEGER,
  forecast_next_start_utc TEXT,
  forecast_next_end_utc TEXT,
  forecast_reg_open_utc TEXT,
  forecast_confidence TEXT CHECK (forecast_confidence IN ('low', 'medium', 'high')),
  last_alerted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (normalized_stem, city)
);

-- 7. events (Core event facts; extracted text only, never raw HTML; UTC timestamps)
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  external_key TEXT NOT NULL UNIQUE,
  cluster_id TEXT REFERENCES event_clusters(id) ON DELETE SET NULL,
  series_id TEXT REFERENCES event_series(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  normalized_stem TEXT NOT NULL,
  description_extract TEXT,
  city TEXT NOT NULL,
  venue_name TEXT,
  address TEXT,
  start_at_utc TEXT,
  end_at_utc TEXT,
  registration_opens_at_utc TEXT,
  registration_deadline_utc TEXT,
  timezone_display TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (
    status IN ('confirmed', 'forecast_inferred', 'cancelled', 'completed')
  ),
  is_conflicting INTEGER NOT NULL DEFAULT 0 CHECK (is_conflicting IN (0, 1)),
  primary_url TEXT NOT NULL,
  registration_url TEXT,
  completeness_ratio REAL NOT NULL DEFAULT 0,
  source_count INTEGER NOT NULL DEFAULT 1,
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (
    verification_status IN ('unverified', 'verified', 'needs_verification', 'organizer_submitted')
  ),
  last_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- 8. event_categories (Many-to-many configurable categories with provenance)
CREATE TABLE IF NOT EXISTS event_categories (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  source_attribution TEXT,
  confidence REAL NOT NULL DEFAULT 80,
  PRIMARY KEY (event_id, category)
);

-- 9. event_sources (Per-source attribution, conditional HTTP state, and diff history)
CREATE TABLE IF NOT EXISTS event_sources (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  source_registry_id TEXT REFERENCES source_registry(id) ON DELETE SET NULL,
  source_url TEXT NOT NULL,
  retrieval_method TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  etag TEXT,
  last_modified TEXT,
  extracted_fields_json TEXT NOT NULL DEFAULT '{}',
  field_provenance_json TEXT NOT NULL DEFAULT '{}',
  diff_history_json TEXT NOT NULL DEFAULT '[]',
  fetched_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (event_id, source_url)
);

-- 10. event_organizers (Link events to organizers with role & source URL)
CREATE TABLE IF NOT EXISTS event_organizers (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  organizer_id TEXT NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'primary_organizer',
  source_url TEXT NOT NULL,
  PRIMARY KEY (event_id, organizer_id)
);

-- 11. event_feedback (Planner signals for Bayesian shrinkage learning k=5)
CREATE TABLE IF NOT EXISTS event_feedback (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal TEXT NOT NULL CHECK (
    signal IN ('interested', 'not_relevant', 'high_priority', 'already_known', 'bad_data')
  ),
  numeric_weight REAL NOT NULL,
  reason TEXT,
  category_snapshot TEXT,
  city_snapshot TEXT,
  created_at TEXT NOT NULL
);

-- 12. preferences (Dynamic config: cities, categories, weights, brand keywords, onboarding)
CREATE TABLE IF NOT EXISTS preferences (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
);

-- 13. event_scores (Computed on read & cached; rewritten ONLY when inputs_hash changes)
CREATE TABLE IF NOT EXISTS event_scores (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  relevance_score REAL NOT NULL,
  sponsorship_score REAL NOT NULL,
  quality_score REAL NOT NULL,
  overall_score REAL NOT NULL,
  confidence_score REAL NOT NULL,
  priority_band TEXT NOT NULL CHECK (priority_band IN ('P1', 'P2', 'P3', 'P4')),
  needs_verification INTEGER NOT NULL DEFAULT 0 CHECK (needs_verification IN (0, 1)),
  breakdown_json TEXT NOT NULL,
  inputs_hash TEXT NOT NULL,
  scoring_version TEXT NOT NULL,
  computed_at TEXT NOT NULL
);

-- 14. sponsorship_opportunities (12 opportunity types, 4 strict evidence classes)
CREATE TABLE IF NOT EXISTS sponsorship_opportunities (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  opportunity_type TEXT NOT NULL CHECK (
    opportunity_type IN (
      'title_sponsor', 'apparel_partner', 'merchandise_partner', 'fitness_partner',
      'community_partner', 'associate_sponsor', 'product_sampling', 'expo_stall',
      'brand_activation', 'giveaways', 'volunteer_apparel', 'prize_partnerships'
    )
  ),
  evidence_class TEXT NOT NULL CHECK (
    evidence_class IN (
      'confirmed_availability',
      'potential_opportunity',
      'historical_sponsorship_evidence',
      'no_information'
    )
  ),
  evidence_text TEXT NOT NULL,
  source_url TEXT NOT NULL,
  historical_sponsors_json TEXT NOT NULL DEFAULT '[]',
  detected_at TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 50,
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (
    verification_status IN ('unverified', 'verified', 'rejected', 'organizer_submitted')
  ),
  verified_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- 15. pipeline_items (Kanban board cards across 8 sponsorship workflow stages)
CREATE TABLE IF NOT EXISTS pipeline_items (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  opportunity_id TEXT REFERENCES sponsorship_opportunities(id) ON DELETE SET NULL,
  stage TEXT NOT NULL CHECK (
    stage IN (
      'identified', 'researching', 'contacted', 'in_talks',
      'proposal_sent', 'won', 'lost', 'not_now'
    )
  ),
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  next_action TEXT,
  next_action_due_utc TEXT,
  overdue_reminded_at TEXT,
  notes TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- 16. outreach_records (Manual contact logs linked to events, organizers, and pipeline)
CREATE TABLE IF NOT EXISTS outreach_records (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  organizer_id TEXT REFERENCES organizers(id) ON DELETE SET NULL,
  pipeline_item_id TEXT REFERENCES pipeline_items(id) ON DELETE SET NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (
    channel IN ('email', 'whatsapp_click_to_chat', 'phone', 'form', 'in_person')
  ),
  summary TEXT NOT NULL,
  contacted_at TEXT NOT NULL,
  response_status TEXT NOT NULL DEFAULT 'awaiting_reply',
  created_at TEXT NOT NULL
);

-- 17. pitch_drafts (Human-reviewed drafts; sourced stats only; never auto-sent)
CREATE TABLE IF NOT EXISTS pitch_drafts (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  organizer_id TEXT REFERENCES organizers(id) ON DELETE SET NULL,
  pipeline_item_id TEXT REFERENCES pipeline_items(id) ON DELETE SET NULL,
  outreach_record_id TEXT REFERENCES outreach_records(id) ON DELETE SET NULL,
  template_key TEXT NOT NULL,
  offer_summary TEXT NOT NULL,
  generated_body TEXT NOT NULL,
  is_ai_polished INTEGER NOT NULL DEFAULT 0 CHECK (is_ai_polished IN (0, 1)),
  sourced_stats_json TEXT NOT NULL DEFAULT '[]',
  review_status TEXT NOT NULL DEFAULT 'draft' CHECK (review_status IN ('draft', 'reviewed', 'used')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 18. event_documents (No R2 in V1: external brochure/deck URLs + extracted text only)
CREATE TABLE IF NOT EXISTS event_documents (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL CHECK (
    doc_type IN ('brochure_link', 'sponsorship_deck_link', 'terms_link', 'press_release')
  ),
  title TEXT NOT NULL,
  external_url TEXT NOT NULL,
  extracted_text TEXT,
  content_hash TEXT,
  source_url TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

-- 19. discovery_runs (v1.0 discovery audit history + duplicate rate metric)
CREATE TABLE IF NOT EXISTS discovery_runs (
  id TEXT PRIMARY KEY,
  run_type TEXT NOT NULL,
  trigger_source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'deferred', 'failed')),
  sources_checked INTEGER NOT NULL DEFAULT 0,
  events_discovered INTEGER NOT NULL DEFAULT 0,
  events_updated INTEGER NOT NULL DEFAULT 0,
  duplicates_merged INTEGER NOT NULL DEFAULT 0,
  duplicate_rate REAL NOT NULL DEFAULT 0,
  errors_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  finished_at TEXT
);

-- 20. job_runs (v1.1 crawler, ingest batches & 6h dispatcher watchdog ledger)
CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  trigger_source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'deferred', 'stopped_quota', 'failed')),
  items_processed INTEGER NOT NULL DEFAULT 0,
  items_written INTEGER NOT NULL DEFAULT 0,
  duplicates_merged INTEGER NOT NULL DEFAULT 0,
  response_summary_json TEXT NOT NULL DEFAULT '{}',
  errors_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  finished_at TEXT
);

-- 21. quota_ledger (Mandatory daily UTC quota governor: D1 reads/writes, Neurons, Telegram, reqs)
CREATE TABLE IF NOT EXISTS quota_ledger (
  date_utc TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (
    metric IN ('d1_reads', 'd1_writes', 'workers_requests', 'neurons', 'telegram_sends')
  ),
  used_count INTEGER NOT NULL DEFAULT 0,
  daily_limit INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (date_utc, metric)
);

-- 22. submissions (Public organizer submit form moderation queue; never auto-published)
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  event_title TEXT NOT NULL,
  city TEXT NOT NULL,
  venue_name TEXT,
  start_date TEXT,
  end_date TEXT,
  category TEXT NOT NULL,
  organizer_name TEXT NOT NULL,
  business_email TEXT NOT NULL,
  business_phone TEXT,
  website_url TEXT,
  sponsorship_package_details TEXT,
  consent_dpdp INTEGER NOT NULL CHECK (consent_dpdp IN (0, 1)),
  moderation_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    moderation_status IN ('pending', 'approved', 'rejected', 'spam')
  ),
  reviewer_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  review_notes TEXT,
  published_event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  submitter_ip_hash TEXT,
  created_at TEXT NOT NULL,
  reviewed_at TEXT
);

-- 23. telegram_links (Per-user one-time code linking & revocable alert subscriptions)
CREATE TABLE IF NOT EXISTS telegram_links (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  telegram_chat_id TEXT UNIQUE,
  telegram_username TEXT,
  link_code_hash TEXT,
  link_code_expires_at TEXT,
  alert_prefs_json TEXT NOT NULL DEFAULT '{"p1_events":true,"deadlines":true,"overdue_pipeline":true,"forecasts":true,"weekly_digest":true,"system_health":true}',
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  linked_at TEXT,
  revoked_at TEXT
);

-- 24. calendar_tokens (Per-user revocable & rotatable .ics calendar feed tokens)
CREATE TABLE IF NOT EXISTS calendar_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_preview TEXT NOT NULL,
  filter_prefs_json TEXT NOT NULL DEFAULT '{"interested":true,"deadlines":true,"pipeline_actions":true}',
  last_accessed_at TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

-- 25. audit_logs (D1 security audit log — Workers Logs has only 3-day retention)
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  request_id TEXT,
  created_at TEXT NOT NULL
);

-- 26. notifications (In-app & Telegram alert history, including stale-crawl & quota banners)
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link_path TEXT,
  channel TEXT NOT NULL DEFAULT 'dashboard' CHECK (channel IN ('dashboard', 'telegram')),
  read_at TEXT,
  created_at TEXT NOT NULL
);

-- 27. events_fts (D1 FTS5 full-text search index over extracted event summaries)
CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
  event_id UNINDEXED,
  title,
  description_extract,
  city,
  venue_name,
  categories_text,
  organizer_names,
  tokenize = 'porter unicode61'
);

-- Targeted Hot-Query Indexes ONLY (every index costs extra D1 rows_written)
CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_events_active_city_start ON events(deleted_at, city, start_at_utc);
CREATE INDEX IF NOT EXISTS idx_sponsorship_event_class ON sponsorship_opportunities(event_id, evidence_class);
CREATE INDEX IF NOT EXISTS idx_pipeline_stage_owner ON pipeline_items(deleted_at, stage, owner_user_id);
CREATE INDEX IF NOT EXISTS idx_feedback_event_created ON event_feedback(event_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
