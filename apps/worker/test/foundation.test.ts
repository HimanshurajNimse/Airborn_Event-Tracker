import { describe, expect, it } from 'vitest';
import { app, runDispatcherWatchdog } from '../src/index';
import { hmacSha256Hex } from '../src/lib/crypto';
import type { Env } from '../src/types';
import { createTestD1Database } from './d1-local-harness';

const TEST_SECRET = 'test-hmac-secret-airborn-v1-0123456789abcdef';

function createEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: createTestD1Database({ seed: true }),
    APP_ENV: 'development',
    DEV_AUTH_ENABLED: 'true',
    SESSION_COOKIE_SECURE: 'false',
    INGEST_HMAC_SECRET: TEST_SECRET,
    ...overrides,
  };
}

async function loginAs(env: Env, email: string) {
  const res = await app.request(
    'http://localhost/api/v1/auth/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    },
    env,
  );
  const setCookie = res.headers.get('Set-Cookie') ?? '';
  const cookiePair = setCookie.split(';')[0] ?? '';
  const json = (await res.json()) as {
    user?: { id: string; email: string; role: string };
    csrf_token?: string;
    error?: { code: string };
  };
  return { status: res.status, cookie: cookiePair, json };
}

async function signBatch(payload: Record<string, unknown>, secret = TEST_SECRET, tsOverride?: number) {
  const ts = tsOverride ?? Math.floor(Date.now() / 1000);
  const rawBody = JSON.stringify(payload);
  const sig = await hmacSha256Hex(secret, `${ts}.${rawBody}`);
  return {
    rawBody,
    headers: {
      'Content-Type': 'application/json',
      'X-Airborn-Timestamp': String(ts),
      'X-Airborn-Signature': `sha256=${sig}`,
      'Idempotency-Key': String(payload.idempotency_key),
    },
  };
}

describe('Phase 1 Foundation — Auth, RBAC, CSRF, Governance, Quota Governor & Ingest', () => {
  it('enforces email allowlist, HttpOnly cookie sessions, CSRF headers, and RBAC roles', async () => {
    const env = createEnv();

    // 1. Unauthenticated blocked
    const unauth = await app.request('http://localhost/api/v1/dashboard/summary', {}, env);
    expect(unauth.status).toBe(401);

    // 2. Non-allowlisted email rejected & audited
    const intruder = await loginAs(env, 'intruder@unauthorized.org');
    expect(intruder.status).toBe(403);
    expect(intruder.json.error?.code).toBe('ALLOWLIST_DENIED');

    // 3. Viewer can read dashboard & events, but cannot access admin routes
    const viewer = await loginAs(env, 'viewer@airborn.local');
    expect(viewer.status).toBe(200);
    expect(viewer.json.user?.role).toBe('viewer');

    const dashRes = await app.request(
      'http://localhost/api/v1/dashboard/summary',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(dashRes.status).toBe(200);
    const dashData = (await dashRes.json()) as { kpis: { total_active_events: number; p1_opportunities: number } };
    expect(dashData.kpis.total_active_events).toBeGreaterThanOrEqual(4);
    expect(dashData.kpis.p1_opportunities).toBeGreaterThanOrEqual(1);

    const viewerAdminAttempt = await app.request(
      'http://localhost/api/v1/admin/users',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(viewerAdminAttempt.status).toBe(403);

    // 4. Admin mutation requires valid X-CSRF-Token
    const admin = await loginAs(env, 'admin@airborn.local');
    expect(admin.status).toBe(200);

    const missingCsrf = await app.request(
      'http://localhost/api/v1/preferences',
      {
        method: 'PATCH',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cities: ['Nashik', 'Mumbai', 'Pune', 'Nagpur'] }),
      },
      env,
    );
    expect(missingCsrf.status).toBe(403);

    const validCsrf = await app.request(
      'http://localhost/api/v1/preferences',
      {
        method: 'PATCH',
        headers: {
          Cookie: admin.cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': admin.json.csrf_token!,
        },
        body: JSON.stringify({ cities: ['Nashik', 'Mumbai', 'Pune', 'Nagpur'] }),
      },
      env,
    );
    expect(validCsrf.status).toBe(200);
  });

  it('blocks enabling candidate_only listing platforms until ToS/robots audit marks them approved', async () => {
    const env = createEnv();
    const admin = await loginAs(env, 'admin@airborn.local');

    const blockedRes = await app.request(
      'http://localhost/api/v1/admin/sources/src_cand_bookmyshow',
      {
        method: 'PATCH',
        headers: {
          Cookie: admin.cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': admin.json.csrf_token!,
        },
        body: JSON.stringify({ is_enabled: true }),
      },
      env,
    );
    expect(blockedRes.status).toBe(400);
    const body = (await blockedRes.json()) as { error: { code: string } };
    expect(body.error.code).toBe('GOVERNANCE_GATE_BLOCKED');
  });

  it('validates HMAC signatures, SSRF URLs, idempotency, and FTS5 sync on POST /api/v1/ingest', async () => {
    const env = createEnv();

    const validPayload = {
      idempotency_key: 'idem_crawl_2026_12_12_batch_01',
      run_type: 'crawl_daily',
      sent_at_utc: new Date().toISOString(),
      duplicate_rate: 0.05,
      events: [
        {
          external_key: 'mumbai-coastal-10k-2027',
          source_registry_id: 'src_mumbai_road_runners',
          source_priority_tier: 'high',
          source_url: 'https://mumbairoadrunners.example.org/events/coastal-10k-2027',
          retrieval_method: 'rss',
          content_hash: 'sha256_coastal_v1',
          title: 'Mumbai Coastal Dawn 10K & Club Relay 2027',
          normalized_stem: 'mumbai coastal dawn 10k club relay',
          description_extract: 'Timed 10K road race and 4x2.5K club relay with open Apparel Partner inquiry.',
          city: 'Mumbai',
          venue_name: 'Worli Sea Face Promenade',
          start_at_utc: '2027-02-21T00:30:00.000Z',
          registration_deadline_utc: '2027-02-10T18:29:00.000Z',
          primary_url: 'https://mumbairoadrunners.example.org/events/coastal-10k-2027',
          categories: [{ category: 'Running', is_primary: true, confidence: 95 }],
          field_provenance: { title: 'rss.item.title' },
          organizer: {
            name: 'Worli Pacers Running Club',
            normalized_name: 'worli pacers running club',
            public_business_email: 'sponsors@worlipacers.example.org',
            phone_permitted_whatsapp: false,
          },
          opportunities: [
            {
              opportunity_type: 'apparel_partner',
              evidence_class: 'confirmed_availability',
              evidence_text: 'Race kit & dry-fit tee sponsorship open for 2027 relay teams.',
              source_url: 'https://mumbairoadrunners.example.org/events/coastal-10k-2027',
              historical_sponsors: [],
              confidence: 90,
            },
          ],
        },
      ],
    };

    // 1. Bad signature rejected
    const badSig = await app.request(
      'http://localhost/api/v1/ingest',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Airborn-Timestamp': String(Math.floor(Date.now() / 1000)),
          'X-Airborn-Signature': 'sha256=' + '0'.repeat(64),
        },
        body: JSON.stringify(validPayload),
      },
      env,
    );
    expect(badSig.status).toBe(401);

    // 2. SSRF internal URL rejected
    const ssrfPayload = {
      ...validPayload,
      idempotency_key: 'idem_ssrf_attempt',
      events: [{ ...validPayload.events[0], source_url: 'https://127.0.0.1/admin' }],
    };
    const signedSsrf = await signBatch(ssrfPayload);
    const ssrfRes = await app.request(
      'http://localhost/api/v1/ingest',
      { method: 'POST', headers: signedSsrf.headers, body: signedSsrf.rawBody },
      env,
    );
    expect(ssrfRes.status).toBe(422);

    // 3. Valid batch accepted
    const signed = await signBatch(validPayload);
    const okRes = await app.request(
      'http://localhost/api/v1/ingest',
      { method: 'POST', headers: signed.headers, body: signed.rawBody },
      env,
    );
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as { idempotent_replay: boolean; summary: { upserted: number } };
    expect(okData.idempotent_replay).toBe(false);
    expect(okData.summary.upserted).toBe(1);

    // 4. Exact idempotency replay produces zero duplicate writes
    const replayRes = await app.request(
      'http://localhost/api/v1/ingest',
      { method: 'POST', headers: signed.headers, body: signed.rawBody },
      env,
    );
    expect(replayRes.status).toBe(200);
    const replayData = (await replayRes.json()) as { idempotent_replay: boolean };
    expect(replayData.idempotent_replay).toBe(true);

    // 5. FTS5 search finds newly ingested event & rows_read stays bounded
    const viewer = await loginAs(env, 'viewer@airborn.local');
    const searchRes = await app.request(
      'http://localhost/api/v1/events?q=Worli',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      events: Array<{ external_key: string }>;
      meta: { rows_read: number };
    };
    expect(searchJson.events.map((e) => e.external_key)).toContain('mumbai-coastal-10k-2027');
    expect(searchJson.meta.rows_read).toBeLessThan(100);
  });

  it('enforces Quota Governor 60–80% low-priority deferral and >80% crawler cutoff', async () => {
    const env = createEnv();
    const todayUtc = new Date().toISOString().slice(0, 10);

    // Simulate 65% D1 writes used (65,000 / 100,000) -> 60-80% defer_low_priority state
    await env.DB.prepare(
      `INSERT INTO quota_ledger (date_utc, metric, used_count, daily_limit, updated_at)
       VALUES (?, 'd1_writes', 65000, 100000, ?)`,
    )
      .bind(todayUtc, new Date().toISOString())
      .run();

    const lowPrioBatch = {
      idempotency_key: 'idem_quota_65pct_test',
      run_type: 'crawl_daily',
      sent_at_utc: new Date().toISOString(),
      events: [
        {
          external_key: 'pune-brevet-200k-2027',
          source_registry_id: 'src_maharashtra_cycling', // configured as priority_tier = 'low'
          source_priority_tier: 'low',
          source_url: 'https://mhcycling.example.org/events/pune-brevet-200k',
          retrieval_method: 'rss',
          content_hash: 'sha256_brevet_01',
          title: 'Pune Sinhagad 200K Audax Brevet',
          normalized_stem: 'pune sinhagad 200k audax brevet',
          city: 'Pune',
          primary_url: 'https://mhcycling.example.org/events/pune-brevet-200k',
          categories: [{ category: 'Cycling', is_primary: true, confidence: 90 }],
        },
      ],
    };
    const signed65 = await signBatch(lowPrioBatch);
    const res65 = await app.request(
      'http://localhost/api/v1/ingest',
      { method: 'POST', headers: signed65.headers, body: signed65.rawBody },
      env,
    );
    expect(res65.status).toBe(202);
    const json65 = (await res65.json()) as { summary: { deferred_low_priority: number; upserted: number } };
    expect(json65.summary.deferred_low_priority).toBe(1);
    expect(json65.summary.upserted).toBe(0);

    // Simulate 82% D1 writes used (82,000 / 100,000) -> >80% protect_reserve hard stop for crawler
    await env.DB.prepare(`UPDATE quota_ledger SET used_count = 82000 WHERE date_utc = ? AND metric = 'd1_writes'`)
      .bind(todayUtc)
      .run();

    const highPrioBatch = {
      ...lowPrioBatch,
      idempotency_key: 'idem_quota_82pct_test',
      events: [
        {
          ...lowPrioBatch.events[0],
          source_registry_id: 'src_nashik_runners_club',
          source_priority_tier: 'high',
        },
      ],
    };
    const signed82 = await signBatch(highPrioBatch);
    const res82 = await app.request(
      'http://localhost/api/v1/ingest',
      { method: 'POST', headers: signed82.headers, body: signed82.rawBody },
      env,
    );
    expect(res82.status).toBe(429);

    // Meanwhile, human dashboard access still works using the protected 20% reserve!
    const admin = await loginAs(env, 'admin@airborn.local');
    expect(admin.status).toBe(200);
  });

  it('raises a stale-crawl watchdog warning when last crawl exceeds 36 hours', async () => {
    const env = createEnv();
    const fortyHoursAgo = new Date(Date.now() - 40 * 3_600_000).toISOString();
    await env.DB.prepare('UPDATE job_runs SET finished_at = ?').bind(fortyHoursAgo).run();

    const result = await runDispatcherWatchdog(env);
    expect(result.stale).toBe(true);

    // A second watchdog tick must still recognize the crawler as stale (never masked by dispatcher_watchdog rows)
    const secondTick = await runDispatcherWatchdog(env);
    expect(secondTick.stale).toBe(true);

    const ntf = await env.DB.prepare(
      "SELECT title, severity FROM notifications WHERE alert_type = 'crawl_stale_watchdog' LIMIT 1",
    ).first<{ title: string; severity: string }>();
    expect(ntf?.severity).toBe('warning');
  });

  it('performs automated 6h watchdog housekeeping (past events, DPDP retention redaction, sessions) and preflight cache export', async () => {
    const env = createEnv();
    const now = new Date('2026-12-20T12:00:00.000Z');
    const pastIso = '2026-12-01T00:30:00.000Z';

    // 1. Insert a past confirmed event, an expired DPDP organizer contact, and an expired session
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE events SET start_at_utc = ?, end_at_utc = NULL, status = 'confirmed' WHERE id = 'evt_nashik_trail_2027'`,
      ).bind(pastIso),
      env.DB.prepare(
        `UPDATE organizers
         SET public_business_email = 'expired-sponsor@example.org',
             public_business_phone = '+91-9822000000',
             retention_expires_at = ?
         WHERE id = 'org_godavari_endurance'`,
      ).bind(pastIso),
      env.DB.prepare(
        `INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at)
         VALUES ('ses_expired_test', 'usr_viewer_01', 'hash_expired_test', 'csrf_test', ?, ?)`,
      ).bind(pastIso, pastIso),
    ]);

    const summary = await runDispatcherWatchdog(env, now);
    expect(summary.past_events_completed).toBeGreaterThanOrEqual(1);
    expect(summary.dpdp_organizers_redacted).toBe(1);
    expect(summary.expired_sessions_pruned).toBe(1);

    const archivedEvt = await env.DB.prepare(`SELECT status FROM events WHERE id = 'evt_nashik_trail_2027'`).first<{
      status: string;
    }>();
    expect(archivedEvt?.status).toBe('completed');

    const redactedOrg = await env.DB.prepare(
      `SELECT public_business_email, public_business_phone, retention_expires_at FROM organizers WHERE id = 'org_godavari_endurance'`,
    ).first<{
      public_business_email: string | null;
      public_business_phone: string | null;
      retention_expires_at: string | null;
    }>();
    expect(redactedOrg?.public_business_email).toBeNull();
    expect(redactedOrg?.public_business_phone).toBeNull();
    expect(redactedOrg?.retention_expires_at).toBeNull();

    // Audit log must NEVER store the redacted email/phone values (DPDP compliance)
    const auditRow = await env.DB.prepare(
      `SELECT metadata_json FROM audit_logs WHERE action = 'organizer.dpdp_retention_auto_redacted' LIMIT 1`,
    ).first<{ metadata_json: string }>();
    expect(auditRow?.metadata_json).not.toContain('expired-sponsor@example.org');
    expect(auditRow?.metadata_json).not.toContain('9822000000');

    // 2. HMAC-signed GET /api/v1/crawler/sources returns quota_gate, conditional_cache & events_to_verify
    const ts = Math.floor(Date.now() / 1000);
    const sig = await hmacSha256Hex(TEST_SECRET, `${ts}.`);
    const preflightRes = await app.request(
      'http://localhost/api/v1/crawler/sources',
      {
        headers: {
          'X-Airborn-Timestamp': String(ts),
          'X-Airborn-Signature': `sha256=${sig}`,
        },
      },
      env,
    );
    expect(preflightRes.status).toBe(200);
    const preflightJson = (await preflightRes.json()) as {
      quota_gate: { allowed: boolean; code: string };
      conditional_cache: Array<{ url: string; content_hash: string }>;
      events_to_verify: Array<{ id: string }>;
    };
    expect(preflightJson.quota_gate.allowed).toBe(true);
    expect(preflightJson.quota_gate.code).toBe('OK');
    expect(preflightJson.conditional_cache.length).toBeGreaterThan(0);
    expect(preflightJson.events_to_verify.length).toBeGreaterThan(0);
  });
});
