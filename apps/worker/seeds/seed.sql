-- Live Workspace Seed Data for Airborn Event Intelligence (PRD v1.1)
-- IMPORTANT POLICY: Zero assumed/synthetic events or invented dates are seeded here.
-- All live events and dates MUST be scraped verbatim from approved official sources (or left NULL when TBC/unannounced).

-- 1. Staff Allowlist Users (Admin, Planner, Viewer)
INSERT OR REPLACE INTO users (id, email, name, role, is_allowlisted, oauth_provider, created_at, updated_at)
VALUES
  ('usr_admin_01', 'admin@airborn.local', 'Aarav Kulkarni (Admin)', 'admin', 1, 'dev_local', '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('usr_planner_01', 'planner@airborn.local', 'Meera Deshmukh (Planner)', 'planner', 1, 'dev_local', '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('usr_viewer_01', 'viewer@airborn.local', 'Rohan Joshi (Viewer)', 'viewer', 1, 'dev_local', '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z');

-- 2. Configurable Preferences (Cities, Categories, Brand Focus, Scoring Weights)
INSERT OR REPLACE INTO preferences (key, value_json, updated_by, updated_at)
VALUES
  ('cities', '["Nashik","Mumbai","Pune"]', 'usr_admin_01', '2026-12-19T08:00:00.000Z'),
  ('categories', '["Running","Trail running","Functional fitness","Fitness","Cycling","Endurance","Community","Other"]', 'usr_admin_01', '2026-12-19T08:00:00.000Z'),
  ('brand_focus', '{"priority_categories":["Running","Trail running","Functional fitness","Cycling","Endurance"],"priority_opportunity_types":["apparel_partner","merchandise_partner","fitness_partner","volunteer_apparel","title_sponsor","community_partner"],"keywords":["marathon","10k","half marathon","trail","hyrox","throwdown","functional","brevet","triathlon","duathlon","apparel","kit","finisher tee"]}', 'usr_admin_01', '2026-12-19T08:00:00.000Z'),
  ('scoring_weights', '{"version":"v1.1.0","overallBlend":{"relevance":0.6,"sponsorship":0.4},"relevance":{"plannerInterest":30,"brandFit":25,"audienceRelevance":20,"location":15,"organizerCredibility":10},"sponsorship":{"evidenceStrength":40,"opportunityTypeFit":25,"contactability":20,"timingLeadTime":15},"shrinkageK":5,"lowConfidenceThreshold":60}', 'usr_admin_01', '2026-12-19T08:00:00.000Z'),
  ('onboarding', '{"completed":true,"seeded_cities":["Nashik","Mumbai","Pune"],"seeded_categories":["Running","Trail running","Functional fitness","Cycling","Endurance"]}', 'usr_admin_01', '2026-12-19T08:00:00.000Z');

-- 3. Verified Real Source Registry (robots.txt audited official Maharashtra sites + disabled candidate_only commercial platforms)
INSERT OR REPLACE INTO source_registry (
  id, name, url_pattern, base_url, cities_json, discovery_method,
  tos_audit_result, robots_audit_result, permission_status, is_enabled, priority_tier,
  crawl_interval_hours, rate_limit_seconds, owner_user_id, last_success_at, last_checked_at, created_at, updated_at
) VALUES
  ('src_inbound_submissions', 'Airborn Organizer Submit Portal', 'https://airborn.workers.dev/submit', 'https://airborn.workers.dev', '["Nashik","Mumbai","Pune"]', 'submission',
   'First-party inbound form with explicit DPDP consent', 'First-party endpoint', 'approved', 1, 'high', 1, 0, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_procam_tata_mumbai', 'Tata Mumbai Marathon — Procam Official Site', 'https://tatamumbaimarathon.procam.in/', 'https://tatamumbaimarathon.procam.in', '["Mumbai"]', 'html',
   'Public official race organizer website publishing race date & sponsor tiers', 'Allowed (User-agent: *, Allow: /)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_lokmat_mahamarathon', 'Lokmat MahaMarathon — Official Circuit Site', 'https://www.mahamarathon.com/', 'https://www.mahamarathon.com', '["Nashik","Mumbai","Pune"]', 'html',
   'Public official marathon circuit homepage publishing Nashik, Pune & Mumbai chapter dates', 'Allowed (User-agent: *, Disallow: /wordfence_bkp/ only)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_pune_runners_club', 'PuneRunners Club — Official Upcoming Slate', 'https://punerunners.com/', 'https://punerunners.com', '["Pune"]', 'html',
   'Public running club site with explicit open public-page policy & partner inquiry callout', 'Allowed ("Public pages are open; the CMS is not", User-agent: *, Allow: /)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_pune_runners_races', 'PuneRunners Club — Maharashtra & India Race Calendar', 'https://punerunners.com/races/', 'https://punerunners.com', '["Nashik","Mumbai","Pune"]', 'html',
   'Public Pune race directory publishing verified race dates and TBC markers', 'Allowed (User-agent: *, Allow: /)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_nashik_mvp_marathon', 'Nashik MVP Marathon — Official Site', 'https://www.nashikmvpmarathon.org/', 'https://www.nashikmvpmarathon.org', '["Nashik"]', 'html',
   'Public official Nashik MVP Marathon landing page & race office contact', 'Allowed on / (Disallow: /marathon/, /marathon2026/)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_jg_trimbak_ultra', 'The Trimbak Ultra (Nashik) — Jumping Gorilla Official Site', 'https://thejumpinggorilla.com/the-trimbak-ultra/', 'https://thejumpinggorilla.com', '["Nashik"]', 'html',
   'Public official Sahyadri trail ultra race page for Trimbakeshwar, Nashik', 'Allowed (User-agent: *, only /wp-admin/ & cart disallowed)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', NULL, NULL, '2026-12-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z'),
  ('src_jg_satmal_ultra', 'Satmal Fortline Mountain Trail Ultra (Nashik) — Official Site', 'https://thejumpinggorilla.com/satmal-fortline-ultra/', 'https://thejumpinggorilla.com', '["Nashik"]', 'html',
   'Public official Nashik mountain trail ultra race page', 'Allowed (User-agent: *, only /wp-admin/ & cart disallowed)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', NULL, NULL, '2026-12-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z'),
  ('src_jg_mawla_ghaati', 'The Great Mawla Ghaati Ultra (Pune) — Official Site', 'https://thejumpinggorilla.com/the-great-mawla-ghaati-ultra/', 'https://thejumpinggorilla.com', '["Pune"]', 'html',
   'Public official Pune Sahyadri mountain ultra race page', 'Allowed (User-agent: *, only /wp-admin/ & cart disallowed)', 'approved', 1, 'high', 24, 3, 'usr_admin_01', NULL, NULL, '2026-12-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z'),
  ('src_cand_bookmyshow', 'BookMyShow Sports Listing (Candidate)', 'https://in.bookmyshow.com/explore/sports-*', 'https://in.bookmyshow.com', '["Mumbai","Pune","Nashik"]', 'html',
   'RESTRICTED: Commercial ticketing ToS prohibits automated scraping without partner license', 'Disallows automated bots on listing routes', 'candidate_only', 0, 'low', 168, 5, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_cand_allevents', 'AllEvents.in Sports (Candidate)', 'https://allevents.in/*/sports', 'https://allevents.in', '["Mumbai","Pune","Nashik"]', 'json_ld',
   'CANDIDATE ONLY: Pending written ToS review before any crawling', 'Requires review', 'candidate_only', 0, 'low', 168, 5, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_cand_townscript', 'Townscript Marathons (Candidate)', 'https://www.townscript.com/in/*/marathons', 'https://www.townscript.com', '["Mumbai","Pune","Nashik"]', 'json_ld',
   'CANDIDATE ONLY: Prefer direct race organizer domain until platform terms verified', 'Requires review', 'candidate_only', 0, 'low', 168, 5, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z'),
  ('src_cand_district', 'District Fitness & Outdoors (Candidate)', 'https://www.district.in/events/*', 'https://www.district.in', '["Mumbai","Pune"]', 'playwright_whitelisted',
   'CANDIDATE ONLY: Commercial JS platform; disabled until terms permit', 'Disallowed by governance gate', 'candidate_only', 0, 'low', 168, 5, 'usr_admin_01', NULL, NULL, '2026-12-19T08:00:00.000Z', '2026-12-19T08:00:00.000Z');
