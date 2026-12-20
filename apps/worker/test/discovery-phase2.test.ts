import { describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { hmacSha256Hex } from '../src/lib/crypto';
import type { Env } from '../src/types';
import { createTestD1Database } from './d1-local-harness';

const TEST_SECRET = 'test-hmac-secret-airborn-v1-0123456789abcdef';

function createEnv(): Env {
  return {
    DB: createTestD1Database({ seed: true }),
    APP_ENV: 'development',
    DEV_AUTH_ENABLED: 'true',
    SESSION_COOKIE_SECURE: 'false',
    INGEST_HMAC_SECRET: TEST_SECRET,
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
  const cookie = (res.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
  const json = (await res.json()) as { csrf_token: string };
  return { cookie, csrf: json.csrf_token };
}

describe('Phase 2 Discovery — Multi-Source Cluster Ingest, Filters, Manual URL & Source Registration', () => {
  it('persists deduplicated multi-source clusters, conflict metadata, and duplicate_rate on /api/v1/ingest', async () => {
    const env = createEnv();
    const ts = Math.floor(Date.now() / 1000);

    const payload = {
      idempotency_key: 'idem_phase2_cluster_01',
      run_type: 'crawl_daily',
      sent_at_utc: new Date().toISOString(),
      duplicate_rate: 0.3333,
      events: [
        {
          external_key: 'pune-mulshi-trail-ultra-2027',
          source_registry_id: 'src_pune_running_clubs',
          source_priority_tier: 'high',
          source_url: 'https://punetrailrunners.example.org/events/mulshi-ultra-2027',
          retrieval_method: 'json_ld',
          content_hash: 'sha256_mulshi_a',
          title: 'Pune Mulshi Trail Ultra 50K 2027',
          normalized_stem: 'pune mulshi trail ultra 50k',
          city: 'Pune',
          venue_name: 'Mulshi Dam Eco Camp',
          start_at_utc: '2027-03-21T00:00:00.000Z',
          is_conflicting: true,
          conflict_fields: {
            venue_name: [
              'Mulshi Dam Eco Camp (src_pune_running_clubs)',
              'Tamhini Ghat Crest Start (src_maharashtra_cycling)',
            ],
          },
          primary_url: 'https://punetrailrunners.example.org/events/mulshi-ultra-2027',
          categories: [{ category: 'Trail running', is_primary: true, confidence: 95 }],
          duplicate_count: 2,
          match_confidence: 91.5,
          additional_sources: [
            {
              source_registry_id: 'src_maharashtra_cycling',
              source_url: 'https://mhcycling.example.org/events/mulshi-ultra-2027',
              retrieval_method: 'rss',
              content_hash: 'sha256_mulshi_b',
              field_provenance: { venue_name: 'rss.summary' },
            },
          ],
        },
      ],
    };

    const rawBody = JSON.stringify(payload);
    const sig = await hmacSha256Hex(TEST_SECRET, `${ts}.${rawBody}`);
    const ingestRes = await app.request(
      'http://localhost/api/v1/ingest',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Airborn-Timestamp': String(ts),
          'X-Airborn-Signature': `sha256=${sig}`,
        },
        body: rawBody,
      },
      env,
    );
    expect(ingestRes.status).toBe(200);
    const ingestData = (await ingestRes.json()) as {
      summary: { duplicates_merged: number; duplicate_rate: number };
    };
    expect(ingestData.summary.duplicates_merged).toBe(1);
    expect(ingestData.summary.duplicate_rate).toBeCloseTo(0.3333);

    // Filter events by category + conflicting flag
    const viewer = await loginAs(env, 'viewer@airborn.local');
    const filterRes = await app.request(
      'http://localhost/api/v1/events?city=Pune&category=Trail%20running&conflicting=true',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(filterRes.status).toBe(200);
    const filterJson = (await filterRes.json()) as {
      events: Array<{ id: string; external_key: string; source_count: number }>;
      total_pages: number;
    };
    expect(filterJson.events).toHaveLength(1);
    expect(filterJson.events[0]!.external_key).toBe('pune-mulshi-trail-ultra-2027');
    expect(filterJson.events[0]!.source_count).toBe(2);

    // Event detail confirms both sources and conflict metadata stored
    const detailRes = await app.request(
      `http://localhost/api/v1/events/${filterJson.events[0]!.id}`,
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    const detailJson = (await detailRes.json()) as {
      sources: unknown[];
      cluster: { duplicate_count: number; conflict_fields_json: string };
    };
    expect(detailJson.sources).toHaveLength(2);
    expect(detailJson.cluster.duplicate_count).toBe(2);
    expect(JSON.parse(detailJson.cluster.conflict_fields_json).venue_name).toHaveLength(2);
  });

  it('supports SSRF-guarded manual URL ingestion, new source governance checks, and manual crawl dispatch', async () => {
    const env = createEnv();
    const planner = await loginAs(env, 'planner@airborn.local');

    // 1. SSRF private IP blocked on manual URL paste
    const ssrfPaste = await app.request(
      'http://localhost/api/v1/admin/discovery/paste-url',
      {
        method: 'POST',
        headers: {
          Cookie: planner.cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': planner.csrf,
        },
        body: JSON.stringify({
          url: 'https://192.168.1.50/internal-event',
          title_hint: 'SSRF Probe',
          city: 'Mumbai',
        }),
      },
      env,
    );
    expect(ssrfPaste.status).toBe(422);

    // 2. Valid public HTTPS URL accepted and indexed in FTS5
    const okPaste = await app.request(
      'http://localhost/api/v1/admin/discovery/paste-url',
      {
        method: 'POST',
        headers: {
          Cookie: planner.cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': planner.csrf,
        },
        body: JSON.stringify({
          url: 'https://powairun.example.org/2027',
          title_hint: 'Powai Lake Dawn Half Marathon 2027',
          city: 'Mumbai',
          category: 'Running',
        }),
      },
      env,
    );
    expect(okPaste.status).toBe(201);

    // 3. Admin registers new source (governance gate rejects enabled candidate_only)
    const admin = await loginAs(env, 'admin@airborn.local');
    const badSrc = await app.request(
      'http://localhost/api/v1/admin/sources',
      {
        method: 'POST',
        headers: {
          Cookie: admin.cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': admin.csrf,
        },
        body: JSON.stringify({
          id: 'src_new_unverified_listing',
          name: 'Unverified Listing',
          base_url: 'https://listing.example.org',
          url_pattern: 'https://listing.example.org/*',
          cities: ['Mumbai'],
          discovery_method: 'html',
          tos_audit_result: 'Not yet audited',
          robots_audit_result: 'Pending',
          permission_status: 'candidate_only',
          is_enabled: true,
        }),
      },
      env,
    );
    expect(badSrc.status).toBe(400);

    // 4. Admin triggers manual discovery run
    const runRes = await app.request(
      'http://localhost/api/v1/admin/discovery/run',
      {
        method: 'POST',
        headers: {
          Cookie: admin.cookie,
          'X-CSRF-Token': admin.csrf,
        },
      },
      env,
    );
    expect(runRes.status).toBe(200);

    // 5. Duplicate source ID returns 409 CONFLICT instead of 500
    const dupSrc = await app.request(
      'http://localhost/api/v1/admin/sources',
      {
        method: 'POST',
        headers: {
          Cookie: admin.cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': admin.csrf,
        },
        body: JSON.stringify({
          id: 'src_nashik_runners_club',
          name: 'Duplicate ID Attempt',
          base_url: 'https://nashikrunners.example.org',
          url_pattern: 'https://nashikrunners.example.org/*',
          cities: ['Nashik'],
          discovery_method: 'rss',
          tos_audit_result: 'Public RSS',
          robots_audit_result: 'Allowed',
          permission_status: 'approved',
          is_enabled: true,
        }),
      },
      env,
    );
    expect(dupSrc.status).toBe(409);
  });

  it('prevents duplicate sponsorship rows on 48h refresh, updates source_count across runs, and caches scores on read', async () => {
    const env = createEnv();
    const baseEvent = {
      external_key: 'nashik-gangapur-10k-2027',
      source_registry_id: 'src_nashik_runners_club',
      source_priority_tier: 'high',
      source_url: 'https://nashikrunners.example.org/events/gangapur-10k-2027',
      retrieval_method: 'json_ld',
      content_hash: 'sha256_refresh_v1',
      title: 'Nashik Gangapur Sunset 10K 2027',
      normalized_stem: 'nashik gangapur sunset 10k',
      city: 'Nashik',
      venue_name: 'Gangapur Dam Viewpoint',
      start_at_utc: '2027-04-04T11:30:00.000Z',
      primary_url: 'https://nashikrunners.example.org/events/gangapur-10k-2027',
      categories: [{ category: 'Running', is_primary: true, confidence: 95 }],
      opportunities: [
        {
          opportunity_type: 'apparel_partner',
          evidence_class: 'confirmed_availability',
          evidence_text: 'Open apparel partner tier v1.',
          source_url: 'https://nashikrunners.example.org/events/gangapur-10k-2027',
          historical_sponsors: [],
          confidence: 90,
        },
      ],
    };

    const postIngest = async (idem: string, evObj: Record<string, unknown>) => {
      const ts = Math.floor(Date.now() / 1000);
      const raw = JSON.stringify({
        idempotency_key: idem,
        run_type: 'refresh_48h',
        sent_at_utc: new Date().toISOString(),
        events: [evObj],
      });
      const sig = await hmacSha256Hex(TEST_SECRET, `${ts}.${raw}`);
      return app.request(
        'http://localhost/api/v1/ingest',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Airborn-Timestamp': String(ts),
            'X-Airborn-Signature': `sha256=${sig}`,
          },
          body: raw,
        },
        env,
      );
    };

    // Run 1: initial discovery
    expect((await postIngest('idem_refresh_run_1', baseEvent)).status).toBe(200);

    // Run 2: 48h refresh with updated content_hash & updated sponsorship text from same source
    const refreshedEvent = {
      ...baseEvent,
      content_hash: 'sha256_refresh_v2',
      opportunities: [
        {
          ...baseEvent.opportunities[0],
          evidence_text: 'Open apparel partner tier v2 (updated deadline).',
        },
      ],
    };
    expect((await postIngest('idem_refresh_run_2', refreshedEvent)).status).toBe(200);

    // Run 3: Second independent source discovers the exact same external_key in a later run
    const secondSourceEvent = {
      ...baseEvent,
      source_registry_id: 'src_afi_calendar',
      source_url: 'https://indianathletics-cal.example.org/calendar/gangapur-10k-2027',
      content_hash: 'sha256_afi_v1',
      opportunities: [],
    };
    expect((await postIngest('idem_refresh_run_3', secondSourceEvent)).status).toBe(200);

    const viewer = await loginAs(env, 'viewer@airborn.local');
    const listRes = await app.request(
      'http://localhost/api/v1/events?city=Nashik&q=Sunset',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    const listJson = (await listRes.json()) as {
      events: Array<{ id: string; source_count: number; opportunities: Array<{ evidence_text: string }> }>;
    };
    expect(listJson.events).toHaveLength(1);
    const ev = listJson.events[0]!;
    // Must have 1 refreshed sponsorship row (not 2 duplicates!) and source_count === 2 across separate runs
    expect(ev.opportunities).toHaveLength(1);
    expect(ev.opportunities[0]!.evidence_text).toContain('v2');
    expect(ev.source_count).toBe(2);

    // Verify read-cached event_scores writes 0 score rows when inputs haven't changed on repeat detail read
    const detail1 = await app.request(
      `http://localhost/api/v1/events/${ev.id}`,
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(detail1.status).toBe(200);
    const d1Json = (await detail1.json()) as { meta: { score_rows_written: number; rows_read: number } };
    expect(d1Json.meta.score_rows_written).toBe(0);
    expect(d1Json.meta.rows_read).toBeLessThan(20);
  });
});
