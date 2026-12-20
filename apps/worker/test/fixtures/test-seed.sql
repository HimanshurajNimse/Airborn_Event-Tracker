-- Local Development Seed Data for Airborn Event Intelligence (PRD v1.1)
-- Covers allowlisted staff roles, Phase 0 source_registry audit, configurable preferences,
-- and representative Nashik, Mumbai & Pune sports events with strict provenance.

-- 1. Staff Allowlist Users (Admin, Planner, Viewer)
INSERT OR REPLACE INTO users (id, email, name, role, is_allowlisted, oauth_provider, created_at, updated_at)
VALUES
  ('usr_admin_01', 'admin@airborn.local', 'Aarav Kulkarni (Admin)', 'admin', 1, 'dev_local', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('usr_planner_01', 'planner@airborn.local', 'Meera Deshmukh (Planner)', 'planner', 1, 'dev_local', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('usr_viewer_01', 'viewer@airborn.local', 'Rohan Joshi (Viewer)', 'viewer', 1, 'dev_local', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z');

-- 2. Configurable Preferences (Cities, Categories, Brand Focus, Scoring Weights)
INSERT OR REPLACE INTO preferences (key, value_json, updated_by, updated_at)
VALUES
  ('cities', '["Nashik","Mumbai","Pune"]', 'usr_admin_01', '2026-12-12T08:00:00.000Z'),
  ('categories', '["Running","Trail running","Functional fitness","Fitness","Cycling","Endurance","Community","Other"]', 'usr_admin_01', '2026-12-12T08:00:00.000Z'),
  ('brand_focus', '{"priority_categories":["Running","Trail running","Functional fitness","Cycling","Endurance"],"priority_opportunity_types":["apparel_partner","merchandise_partner","fitness_partner","volunteer_apparel","title_sponsor","community_partner"],"keywords":["marathon","10k","half marathon","trail","hyrox","throwdown","functional","brevet","triathlon","duathlon","apparel","kit","finisher tee"]}', 'usr_admin_01', '2026-12-12T08:00:00.000Z'),
  ('scoring_weights', '{"version":"v1.1.0","overallBlend":{"relevance":0.6,"sponsorship":0.4},"relevance":{"plannerInterest":30,"brandFit":25,"audienceRelevance":20,"location":15,"organizerCredibility":10},"sponsorship":{"evidenceStrength":40,"opportunityTypeFit":25,"contactability":20,"timingLeadTime":15},"shrinkageK":5,"lowConfidenceThreshold":60}', 'usr_admin_01', '2026-12-12T08:00:00.000Z'),
  ('onboarding', '{"completed":true,"seeded_cities":["Nashik","Mumbai","Pune"],"seeded_categories":["Running","Trail running","Functional fitness","Cycling","Endurance"]}', 'usr_admin_01', '2026-12-12T08:00:00.000Z');

-- 3. Phase 0 Source Registry (Approved public feeds/organizers + Candidate-Only disabled listing platforms)
INSERT OR REPLACE INTO source_registry (
  id, name, url_pattern, base_url, cities_json, discovery_method,
  tos_audit_result, robots_audit_result, permission_status, is_enabled, priority_tier,
  crawl_interval_hours, rate_limit_seconds, owner_user_id, last_success_at, last_checked_at, created_at, updated_at
) VALUES
  ('src_inbound_submissions', 'Airborn Organizer Submit Portal', 'https://airborn.workers.dev/submit', 'https://airborn.workers.dev', '["Nashik","Mumbai","Pune"]', 'submission',
   'First-party inbound form with explicit DPDP consent', 'First-party endpoint', 'approved', 1, 'high', 1, 0, 'usr_admin_01', '2026-12-12T07:30:00.000Z', '2026-12-12T07:30:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_nashik_runners_club', 'Nashik Runners & Grape County Endurance Feed', 'https://nashikrunners.example.org/events/*', 'https://nashikrunners.example.org', '["Nashik"]', 'json_ld',
   'Public club website publishing Schema.org SportsEvent metadata', 'Allowed (User-agent: *, Crawl-delay: 3)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', '2026-12-12T06:15:00.000Z', '2026-12-12T06:15:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_hyrox_india_public', 'HYROX & Functional Fitness India Public Feed', 'https://hyroxindia-feed.example.org/sitemap.xml', 'https://hyroxindia-feed.example.org', '["Mumbai","Pune"]', 'json_ld',
   'Public race announcement pages with Schema.org Event JSON-LD', 'Allowed (public event pages)', 'approved', 1, 'high', 24, 4, 'usr_admin_01', '2026-12-12T06:18:00.000Z', '2026-12-12T06:18:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_mumbai_road_runners', 'Mumbai Road Runners Community RSS', 'https://mumbairoadrunners.example.org/feed/', 'https://mumbairoadrunners.example.org', '["Mumbai"]', 'rss',
   'Public RSS 2.0 race calendar feed published for community syndication', 'Allowed (/feed/ explicitly open)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', '2026-12-12T06:20:00.000Z', '2026-12-12T06:20:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_pune_running_clubs', 'Pune Running & Sahyadri Trail RSS', 'https://punetrailrunners.example.org/events.xml', 'https://punetrailrunners.example.org', '["Pune"]', 'rss',
   'Public Atom/RSS calendar feed by local endurance club', 'Allowed (Crawl-delay: 3)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', '2026-12-12T06:22:00.000Z', '2026-12-12T06:22:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_maharashtra_cycling', 'Maharashtra Cycling & Triathlon Club Feed', 'https://mhcycling.example.org/rss.xml', 'https://mhcycling.example.org', '["Mumbai","Pune","Nashik"]', 'rss',
   'Public club announcements RSS feed', 'Allowed', 'approved', 1, 'low', 48, 3, 'usr_admin_01', '2026-12-12T06:25:00.000Z', '2026-12-12T06:25:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_afi_calendar', 'Athletics Federation Public Race Calendar', 'https://indianathletics-cal.example.org/calendar', 'https://indianathletics-cal.example.org', '["Mumbai","Pune","Nashik"]', 'html',
   'Public federation race calendar facts', 'Allowed (5s politeness enforced)', 'approved', 1, 'low', 48, 5, 'usr_admin_01', '2026-12-12T06:28:00.000Z', '2026-12-12T06:28:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_cand_bookmyshow', 'BookMyShow Sports Listing (Candidate)', 'https://in.bookmyshow.com/explore/sports-*', 'https://in.bookmyshow.com', '["Mumbai","Pune","Nashik"]', 'html',
   'RESTRICTED: Commercial ticketing ToS prohibits automated scraping without partner license', 'Disallows automated bots on listing routes', 'candidate_only', 0, 'low', 168, 5, 'usr_admin_01', NULL, '2026-12-12T05:00:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_cand_allevents', 'AllEvents.in Sports (Candidate)', 'https://allevents.in/*/sports', 'https://allevents.in', '["Mumbai","Pune","Nashik"]', 'json_ld',
   'CANDIDATE ONLY: Pending written ToS review before any crawling', 'Requires review', 'candidate_only', 0, 'low', 168, 5, 'usr_admin_01', NULL, '2026-12-12T05:00:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_cand_townscript', 'Townscript Marathons (Candidate)', 'https://www.townscript.com/in/*/marathons', 'https://www.townscript.com', '["Mumbai","Pune","Nashik"]', 'json_ld',
   'CANDIDATE ONLY: Prefer direct race organizer domain until platform terms verified', 'Requires review', 'candidate_only', 0, 'low', 168, 5, 'usr_admin_01', NULL, '2026-12-12T05:00:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('src_cand_district', 'District Fitness & Outdoors (Candidate)', 'https://www.district.in/events/*', 'https://www.district.in', '["Mumbai","Pune"]', 'playwright_whitelisted',
   'CANDIDATE ONLY: Commercial JS platform; disabled until terms permit', 'Disallowed by governance gate', 'candidate_only', 0, 'low', 168, 5, 'usr_admin_01', NULL, '2026-12-12T05:00:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z');

-- 4. Organizers (DPDP compliant public business contacts)
INSERT OR REPLACE INTO organizers (
  id, name, normalized_name, website_url, public_business_email, public_business_phone,
  phone_source_url, phone_permitted_whatsapp, city, credibility_score, retention_expires_at, created_at, updated_at
) VALUES
  ('org_godavari_endurance', 'Godavari Endurance & Trail Foundation', 'godavari endurance trail foundation',
   'https://nashikrunners.example.org', 'partnerships@nashikrunners.example.org', '+919822001122',
   'https://nashikrunners.example.org/sponsors', 1, 'Nashik', 88, '2027-12-12T00:00:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('org_westcoast_athletics', 'WestCoast Functional Athletics Collective', 'westcoast functional athletics collective',
   'https://hyroxindia-feed.example.org', 'sponsors@hyroxindia-feed.example.org', '+919820112233',
   'https://hyroxindia-feed.example.org/mumbai-throwdown/partners', 1, 'Mumbai', 92, '2027-12-12T00:00:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('org_sahyadri_multisport', 'Sahyadri Multisport & Brevet Club', 'sahyadri multisport brevet club',
   'https://punetrailrunners.example.org', 'alliances@punetrailrunners.example.org', NULL,
   NULL, 0, 'Pune', 84, '2027-12-12T00:00:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z');

-- 5. Event Clusters & Recurring Series
INSERT OR REPLACE INTO event_clusters (id, canonical_event_id, match_confidence, duplicate_count, conflict_fields_json, created_at, updated_at)
VALUES
  ('clu_nashik_trail_2027', 'evt_nashik_trail_2027', 99.0, 1, '{}', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('clu_mumbai_throwdown_2027', 'evt_mumbai_throwdown_2027', 98.5, 1, '{}', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('clu_pune_duathlon_2027', 'evt_pune_duathlon_2027', 91.0, 2, '{"venue_name":["Balewadi Stadium Velodrome (Pune Trail RSS)","Shree Shiv Chhatrapati Sports Complex Main Gate (MH Cycling RSS)"]}', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('clu_nashik_monsoon_forecast', 'evt_nashik_monsoon_2027_fc', 100.0, 1, '{}', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z');

INSERT OR REPLACE INTO event_series (
  id, organizer_id, series_name, normalized_stem, city, typical_month, edition_count,
  edition_history_json, typical_reg_lead_days, forecast_next_start_utc, forecast_next_end_utc,
  forecast_reg_open_utc, forecast_confidence, created_at, updated_at
) VALUES
  ('ser_nashik_monsoon_10k', 'org_godavari_endurance', 'Nashik Monsoon 10K & Half Marathon', 'nashik monsoon 10k half marathon',
   'Nashik', 7, 3,
   '[{"year":2024,"start_date":"2024-07-21","reg_opened":"2024-04-15"},{"year":2025,"start_date":"2025-07-20","reg_opened":"2025-04-12"},{"year":2026,"start_date":"2026-07-19","reg_opened":"2026-04-10"}]',
   98, '2027-07-18T00:30:00.000Z', '2027-07-18T06:30:00.000Z', '2027-04-11T04:30:00.000Z', 'high',
   '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z');

-- 6. Seed Events (Nashik, Mumbai, Pune — UTC storage, IST display)
INSERT OR REPLACE INTO events (
  id, external_key, cluster_id, series_id, title, normalized_stem, description_extract,
  city, venue_name, address, start_at_utc, end_at_utc, registration_opens_at_utc, registration_deadline_utc,
  status, is_conflicting, primary_url, registration_url, completeness_ratio, source_count,
  verification_status, last_verified_at, created_at, updated_at
) VALUES
  ('evt_nashik_trail_2027', 'nashik-vineyard-trail-half-2027', 'clu_nashik_trail_2027', NULL,
   'Nashik Vineyard Trail & Endurance Half Marathon 2027', 'nashik vineyard trail endurance half marathon',
   'Annual timed 21.1 km trail half marathon, 10 km endurance run and 5 km community run around Gangapur Dam backwaters. Official 2027 Partner Prospectus open for Official Apparel Partner and Finisher Merchandise Partner.',
   'Nashik', 'Gangapur Backwaters Basecamp', 'Gangapur-Trimbak Link Road, Nashik, Maharashtra',
   '2027-02-14T00:30:00.000Z', '2027-02-14T06:30:00.000Z', '2026-11-15T04:30:00.000Z', '2027-01-31T18:29:00.000Z',
   'confirmed', 0, 'https://nashikrunners.example.org/events/vineyard-trail-2027', 'https://nashikrunners.example.org/events/vineyard-trail-2027/register',
   0.95, 1, 'verified', '2026-12-12T06:15:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),

  ('evt_mumbai_throwdown_2027', 'mumbai-hyrox-functional-open-2027', 'clu_mumbai_throwdown_2027', NULL,
   'Mumbai Functional Fitness & Endurance Open 2027', 'mumbai functional fitness endurance open',
   'Two-day indoor hybrid endurance competition combining 8 x 1 km runs with functional workout stations in BKC Mumbai. Inviting Fitness Apparel, Athlete Kit, Volunteer Crew Tee, and Recovery Zone partners.',
   'Mumbai', 'Jio World Convention Exhibition Hall 2', 'Bandra Kurla Complex, Mumbai, Maharashtra',
   '2027-03-06T02:30:00.000Z', '2027-03-07T13:30:00.000Z', '2026-12-01T04:30:00.000Z', '2027-02-20T18:29:00.000Z',
   'confirmed', 0, 'https://hyroxindia-feed.example.org/mumbai-throwdown-2027', 'https://hyroxindia-feed.example.org/mumbai-throwdown-2027/athletes',
   0.95, 1, 'verified', '2026-12-12T06:18:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),

  ('evt_pune_duathlon_2027', 'pune-sahyadri-duathlon-classic-2027', 'clu_pune_duathlon_2027', NULL,
   'Pune Sahyadri Duathlon & Gravel Cycling Classic 2027', 'pune sahyadri duathlon gravel cycling classic',
   'Run-bike-run endurance challenge and 75 km Sahyadri foothill cycling sportive. Organizer page lists Expo Stall bookings and historical hydration/cycling kit sponsors; two feeds report slightly different start-gate venue names.',
   'Pune', 'Balewadi Stadium Velodrome', 'Mahalunge-Balewadi, Pune, Maharashtra',
   '2027-01-24T00:00:00.000Z', '2027-01-24T07:30:00.000Z', '2026-11-01T04:30:00.000Z', '2027-01-12T18:29:00.000Z',
   'confirmed', 1, 'https://punetrailrunners.example.org/events/sahyadri-duathlon-2027', 'https://punetrailrunners.example.org/events/sahyadri-duathlon-2027/entry',
   0.85, 2, 'needs_verification', '2026-12-12T06:25:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),

  ('evt_nashik_monsoon_2027_fc', 'forecast-nashik-monsoon-10k-2027', 'clu_nashik_monsoon_forecast', 'ser_nashik_monsoon_10k',
   'Nashik Monsoon 10K & Half Marathon 2027 — Forecast (inferred)', 'nashik monsoon 10k half marathon',
   'Forecast (inferred) from 3 verified prior editions (2024, 2025, 2026) held on the third Sunday of July in Nashik. Registration historically opens in mid-April (~98 days prior). Automatically replaced once official 2027 dates publish.',
   'Nashik', NULL, NULL,
   '2027-07-18T00:30:00.000Z', '2027-07-18T06:30:00.000Z', '2027-04-11T04:30:00.000Z', NULL,
   'forecast_inferred', 0, 'https://nashikrunners.example.org/series/monsoon-10k', NULL,
   0.55, 1, 'unverified', '2026-12-12T06:15:00.000Z', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z');

INSERT OR REPLACE INTO event_categories (event_id, category, is_primary, source_attribution, confidence) VALUES
  ('evt_nashik_trail_2027', 'Trail running', 1, 'https://nashikrunners.example.org/events/vineyard-trail-2027', 96),
  ('evt_nashik_trail_2027', 'Running', 0, 'https://nashikrunners.example.org/events/vineyard-trail-2027', 92),
  ('evt_mumbai_throwdown_2027', 'Functional fitness', 1, 'https://hyroxindia-feed.example.org/mumbai-throwdown-2027', 98),
  ('evt_mumbai_throwdown_2027', 'Endurance', 0, 'https://hyroxindia-feed.example.org/mumbai-throwdown-2027', 88),
  ('evt_pune_duathlon_2027', 'Endurance', 1, 'https://punetrailrunners.example.org/events/sahyadri-duathlon-2027', 94),
  ('evt_pune_duathlon_2027', 'Cycling', 0, 'https://mhcycling.example.org/rss.xml', 91),
  ('evt_nashik_monsoon_2027_fc', 'Running', 1, 'https://nashikrunners.example.org/series/monsoon-10k', 90);

INSERT OR REPLACE INTO event_organizers (event_id, organizer_id, role, source_url) VALUES
  ('evt_nashik_trail_2027', 'org_godavari_endurance', 'primary_organizer', 'https://nashikrunners.example.org/events/vineyard-trail-2027'),
  ('evt_mumbai_throwdown_2027', 'org_westcoast_athletics', 'primary_organizer', 'https://hyroxindia-feed.example.org/mumbai-throwdown-2027'),
  ('evt_pune_duathlon_2027', 'org_sahyadri_multisport', 'primary_organizer', 'https://punetrailrunners.example.org/events/sahyadri-duathlon-2027'),
  ('evt_nashik_monsoon_2027_fc', 'org_godavari_endurance', 'primary_organizer', 'https://nashikrunners.example.org/series/monsoon-10k');

INSERT OR REPLACE INTO event_sources (
  id, event_id, source_registry_id, source_url, retrieval_method, content_hash, field_provenance_json, fetched_at, created_at
) VALUES
  ('esrc_01', 'evt_nashik_trail_2027', 'src_nashik_runners_club', 'https://nashikrunners.example.org/events/vineyard-trail-2027', 'json_ld', 'sha256_9a41f0c1',
   '{"title":"json_ld.name","start_at_utc":"json_ld.startDate","venue_name":"json_ld.location.name"}', '2026-12-12T06:15:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('esrc_02', 'evt_mumbai_throwdown_2027', 'src_hyrox_india_public', 'https://hyroxindia-feed.example.org/mumbai-throwdown-2027', 'json_ld', 'sha256_7b22e8d4',
   '{"title":"json_ld.name","start_at_utc":"json_ld.startDate","venue_name":"json_ld.location.name"}', '2026-12-12T06:18:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('esrc_03', 'evt_pune_duathlon_2027', 'src_pune_running_clubs', 'https://punetrailrunners.example.org/events/sahyadri-duathlon-2027', 'rss', 'sha256_3c89a112',
   '{"venue_name":"Balewadi Stadium Velodrome"}', '2026-12-12T06:22:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('esrc_04', 'evt_pune_duathlon_2027', 'src_maharashtra_cycling', 'https://mhcycling.example.org/events/sahyadri-duathlon-2027', 'rss', 'sha256_4f90b223',
   '{"venue_name":"Shree Shiv Chhatrapati Sports Complex Main Gate"}', '2026-12-12T06:25:00.000Z', '2026-12-12T08:00:00.000Z');

-- 7. Sponsorship Opportunities (Distinct Evidence Classes — never keyword-inferred)
INSERT OR REPLACE INTO sponsorship_opportunities (
  id, event_id, opportunity_type, evidence_class, evidence_text, source_url,
  historical_sponsors_json, detected_at, confidence, verification_status, created_at, updated_at
) VALUES
  ('opp_01', 'evt_nashik_trail_2027', 'apparel_partner', 'confirmed_availability',
   '2027 Sponsor Page explicitly states: "Official Performance Apparel Partner & Finisher Tee Tier — Open for 2027 season inquiries until 15 Jan 2027."',
   'https://nashikrunners.example.org/sponsors', '["Fast&Up India (2026 Hydration Partner)"]',
   '2026-12-12T06:15:00.000Z', 94, 'verified', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('opp_02', 'evt_mumbai_throwdown_2027', 'fitness_partner', 'confirmed_availability',
   'Partner inquiry section lists open slots for Official Functional Apparel Partner, Volunteer Crew Kit (140 crew shirts), and Athlete Warm-Up Zone.',
   'https://hyroxindia-feed.example.org/mumbai-throwdown/partners', '[]',
   '2026-12-12T06:18:00.000Z', 92, 'verified', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('opp_03', 'evt_pune_duathlon_2027', 'expo_stall', 'historical_sponsorship_evidence',
   '2026 race recap documents Race Expo Partner booths and Prize Merchandise sponsors; 2027 tier sheet not yet published, alliances email listed.',
   'https://punetrailrunners.example.org/events/sahyadri-duathlon-2026-recap', '[" Sahyadri Cycles (2026 Mechanical Partner)"]',
   '2026-12-12T06:22:00.000Z', 72, 'unverified', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z');

-- 8. Sponsorship Pipeline Board Seed Cards
INSERT OR REPLACE INTO pipeline_items (
  id, event_id, opportunity_id, stage, owner_user_id, next_action, next_action_due_utc, notes, position, created_at, updated_at
) VALUES
  ('pip_01', 'evt_nashik_trail_2027', 'opp_01', 'researching', 'usr_planner_01',
   'Review finisher tee quantity tiers & send initial apparel partnership intro', '2026-12-16T12:00:00.000Z',
   'High brand alignment in Nashik home market; public business WhatsApp & email verified.', 1, '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z'),
  ('pip_02', 'evt_mumbai_throwdown_2027', 'opp_02', 'identified', 'usr_planner_01',
   'Prepare volunteer crew kit + podium merchandise bundle proposal', '2026-12-19T12:00:00.000Z',
   'HYROX-format functional fitness crowd fits core training apparel line.', 1, '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z');

-- 9. Pending Organizer Submission (Moderation Queue Preview)
INSERT OR REPLACE INTO submissions (
  id, event_title, city, venue_name, start_date, end_date, category,
  organizer_name, business_email, business_phone, website_url, sponsorship_package_details,
  consent_dpdp, moderation_status, created_at
) VALUES
  ('sub_01', 'Pune Deccan 10K Night Run 2027', 'Pune', 'SP College Ground, Sadashiv Peth', '2027-02-27', '2027-02-27', 'Running',
   'Deccan Striders Sports Foundation', 'raceoffice@deccanstriders.example.org', '+919765009988',
   'https://deccanstriders.example.org/night-run-2027',
   'Seeking Official Apparel & Reflective Race Tee Partner for 1,200 registered runners (brochure link on website).',
   1, 'pending', '2026-12-12T07:30:00.000Z');

-- 10. Recent Job Run & Quota Ledger Baseline
INSERT OR REPLACE INTO job_runs (
  id, job_type, idempotency_key, trigger_source, status, items_processed, items_written, duplicates_merged, started_at, finished_at
) VALUES
  ('job_seed_01', 'crawl_daily', 'idem_seed_2026_12_12_daily', 'github_actions_schedule', 'succeeded', 14, 4, 1, '2026-12-12T06:15:00.000Z', '2026-12-12T06:28:40.000Z');

INSERT OR REPLACE INTO discovery_runs (
  id, run_type, trigger_source, status, sources_checked, events_discovered, events_updated, duplicates_merged, duplicate_rate, started_at, finished_at
) VALUES
  ('drun_seed_01', 'crawl_daily', 'github_actions_schedule', 'succeeded', 6, 4, 4, 1, 0.2, '2026-12-12T06:15:00.000Z', '2026-12-12T06:28:40.000Z');

-- 11. Populate FTS5 Virtual Table for Seeded Events
DELETE FROM events_fts;
INSERT INTO events_fts (event_id, title, description_extract, city, venue_name, categories_text, organizer_names)
VALUES
  ('evt_nashik_trail_2027', 'Nashik Vineyard Trail & Endurance Half Marathon 2027',
   'Annual timed 21.1 km trail half marathon, 10 km endurance run and 5 km community run around Gangapur Dam backwaters. Official 2027 Partner Prospectus open for Official Apparel Partner and Finisher Merchandise Partner.',
   'Nashik', 'Gangapur Backwaters Basecamp', 'Trail running Running', 'Godavari Endurance & Trail Foundation'),
  ('evt_mumbai_throwdown_2027', 'Mumbai Functional Fitness & Endurance Open 2027',
   'Two-day indoor hybrid endurance competition combining 8 x 1 km runs with functional workout stations in BKC Mumbai. Inviting Fitness Apparel, Athlete Kit, Volunteer Crew Tee, and Recovery Zone partners.',
   'Mumbai', 'Jio World Convention Exhibition Hall 2', 'Functional fitness Endurance', 'WestCoast Functional Athletics Collective'),
  ('evt_pune_duathlon_2027', 'Pune Sahyadri Duathlon & Gravel Cycling Classic 2027',
   'Run-bike-run endurance challenge and 75 km Sahyadri foothill cycling sportive. Organizer page lists Expo Stall bookings and historical hydration/cycling kit sponsors.',
   'Pune', 'Balewadi Stadium Velodrome', 'Endurance Cycling', 'Sahyadri Multisport & Brevet Club'),
  ('evt_nashik_monsoon_2027_fc', 'Nashik Monsoon 10K & Half Marathon 2027 — Forecast (inferred)',
   'Forecast (inferred) from 3 verified prior editions (2024, 2025, 2026) held on the third Sunday of July in Nashik.',
   'Nashik', '', 'Running', 'Godavari Endurance & Trail Foundation');
