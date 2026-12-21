import { describe, expect, it } from 'vitest';
import { app } from '../src/index';
import type { Env } from '../src/types';
import { createTestD1Database } from './d1-local-harness';

function createEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: createTestD1Database({ seed: true }),
    APP_ENV: 'development',
    DEV_AUTH_ENABLED: 'true',
    SESSION_COOKIE_SECURE: 'false',
    INGEST_HMAC_SECRET: 'test-hmac-secret-airborn-v1-0123456789abcdef',
    AI_ENABLED: 'false',
    VECTORIZE_ENABLED: 'false',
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
  const cookie = (res.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
  const json = (await res.json()) as { csrf_token: string; user: { id: string; role: string } };
  return { cookie, csrf: json.csrf_token, user: json.user };
}

describe('Phase 5 — Tiered Cited Research Assistant (Tier 1 FTS5 + Vectorize/Workers AI + Quota Fallback)', () => {
  it('answers natural-language sponsorship queries via Tier 1 D1 FTS5 with verifiable citations and 0 Neurons', async () => {
    const env = createEnv();
    const unauth = await app.request('http://localhost/api/v1/assistant/status', {}, env);
    expect(unauth.status).toBe(401);

    const viewer = await loginAs(env, 'viewer@airborn.local');
    const statusRes = await app.request(
      'http://localhost/api/v1/assistant/status',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { active_tier: string; starter_prompts: string[] };
    expect(statusJson.active_tier).toBe('tier_1_fts5');
    expect(statusJson.starter_prompts.length).toBeGreaterThanOrEqual(4);

    const qRes = await app.request(
      'http://localhost/api/v1/assistant/query',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrf,
        },
        body: JSON.stringify({
          question: 'Which upcoming trail runs in Nashik have confirmed apparel partner opportunities?',
        }),
      },
      env,
    );
    expect(qRes.status).toBe(200);
    const qJson = (await qRes.json()) as {
      tier_used: string;
      parsed_intent: { cities: string[]; categories: string[]; opportunity_types: string[] };
      answer: { headline: string; summary_points: string[]; ai_narrative: string | null };
      citations: Array<{ citation_id: string; event_id: string; source_url: string; evidence_class: string }>;
      matched_events: Array<{ id: string; city: string }>;
      meta: { rows_read: number; neurons_used: number };
    };

    expect(qJson.tier_used).toBe('tier_1_fts5');
    expect(qJson.meta.neurons_used).toBe(0);
    expect(qJson.meta.rows_read).toBeLessThan(100);
    expect(qJson.parsed_intent.cities).toContain('Nashik');
    expect(qJson.parsed_intent.categories).toContain('Trail running');
    expect(qJson.parsed_intent.opportunity_types).toContain('apparel_partner');
    expect(qJson.matched_events.map((e) => e.id)).toContain('evt_nashik_trail_2027');
    expect(qJson.citations.length).toBeGreaterThanOrEqual(1);
    expect(qJson.citations[0]?.citation_id).toBe('C1');
    expect(qJson.citations[0]?.source_url).toMatch(/^https:\/\//);
    expect(qJson.answer.summary_points[0]).toContain('[C1]');
    expect(qJson.answer.ai_narrative).toBeNull();

    // Starter prompt asking for direct public business email/WhatsApp must match contactable organizers without false FTS noise
    const contactRes = await app.request(
      'http://localhost/api/v1/assistant/query',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrf,
        },
        body: JSON.stringify({
          question: 'Which organizers have a direct public business email or WhatsApp contact?',
        }),
      },
      env,
    );
    expect(contactRes.status).toBe(200);
    const contactJson = (await contactRes.json()) as {
      parsed_intent: { contactable_only: boolean; fts_tokens: string[] };
      matched_events: Array<{ organizer_email: string | null }>;
    };
    expect(contactJson.parsed_intent.contactable_only).toBe(true);
    expect(contactJson.parsed_intent.fts_tokens).toEqual([]);
    expect(contactJson.matched_events.length).toBeGreaterThanOrEqual(1);
  });

  it('sanitizes FTS5 operator syntax and refuses to hallucinate when no D1 events match', async () => {
    const env = createEnv();
    const viewer = await loginAs(env, 'viewer@airborn.local');

    const res = await app.request(
      'http://localhost/api/v1/assistant/query',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrf,
        },
        body: JSON.stringify({
          question: '"marscolony2099" AND OR NEAR * () ??? unknown race',
        }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      matched_events: unknown[];
      citations: unknown[];
      answer: { headline: string; caveats: string[] };
    };
    expect(json.matched_events).toHaveLength(0);
    expect(json.citations).toHaveLength(0);
    expect(json.answer.headline).toContain('No verified events');
    expect(json.answer.caveats.join(' ')).toContain('Zero-hallucination');
  });

  it('surfaces Forecast (inferred) tags and active sponsorship pipeline cards when asked', async () => {
    const env = createEnv();
    const viewer = await loginAs(env, 'viewer@airborn.local');

    const res = await app.request(
      'http://localhost/api/v1/assistant/query',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrf,
        },
        body: JSON.stringify({
          question: 'Show recurring Forecast (inferred) windows and our active sponsorship pipeline status',
        }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      parsed_intent: { wants_forecasts: boolean; wants_pipeline: boolean };
      pipeline_matches: Array<{ stage: string; event_title: string }>;
      matched_events: Array<{ status: string }>;
    };
    expect(json.parsed_intent.wants_forecasts).toBe(true);
    expect(json.parsed_intent.wants_pipeline).toBe(true);
    expect(json.pipeline_matches.length).toBeGreaterThanOrEqual(1);
    expect(json.matched_events.some((e) => e.status === 'forecast_inferred')).toBe(true);
  });

  it('uses Tier 2 Vectorize + Tier 3 Workers AI when enabled, and auto-degrades to Tier 1 above 80% Neurons quota', async () => {
    const env = createEnv({
      AI_ENABLED: 'true',
      VECTORIZE_ENABLED: 'true',
      AI: {
        async run(model: string) {
          if (model.includes('bge-small')) {
            return { data: [[0.12, 0.34, 0.56]] };
          }
          return {
            response:
              'Based on verified D1 records, Nashik Vineyard Trail & Endurance Half Marathon 2027 offers confirmed apparel partner availability [C1].',
          };
        },
      },
      VECTORIZE: {
        async query() {
          return { matches: [{ id: 'evt_nashik_trail_2027', score: 0.94 }] };
        },
      },
    });
    const viewer = await loginAs(env, 'viewer@airborn.local');

    // 1. Under 60% neuron usage -> Tier 3 Workers AI + Vectorize succeeds & meters neurons
    const aiRes = await app.request(
      'http://localhost/api/v1/assistant/query',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrf,
        },
        body: JSON.stringify({ question: 'Summarize apparel opportunities in Nashik' }),
      },
      env,
    );
    expect(aiRes.status).toBe(200);
    const aiJson = (await aiRes.json()) as {
      tier_used: string;
      answer: { ai_narrative: string | null };
      meta: { neurons_used: number };
    };
    expect(aiJson.tier_used).toBe('tier_3_workers_ai');
    expect(aiJson.answer.ai_narrative).toContain('[C1]');
    expect(aiJson.meta.neurons_used).toBeGreaterThan(0);

    // 2. Simulate 85% daily Neurons consumed (8,500 / 10,000) -> Quota Governor auto-degrades to Tier 1 (0 Neurons)
    const todayUtc = new Date().toISOString().slice(0, 10);
    await env.DB.prepare(
      `INSERT INTO quota_ledger (date_utc, metric, used_count, daily_limit, updated_at)
       VALUES (?, 'neurons', 8500, 10000, ?)
       ON CONFLICT(date_utc, metric) DO UPDATE SET used_count = 8500`,
    )
      .bind(todayUtc, new Date().toISOString())
      .run();

    const fallbackRes = await app.request(
      'http://localhost/api/v1/assistant/query',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrf,
        },
        body: JSON.stringify({ question: 'Summarize apparel opportunities in Nashik' }),
      },
      env,
    );
    expect(fallbackRes.status).toBe(200);
    const fbJson = (await fallbackRes.json()) as {
      tier_used: string;
      fallback_reason: string | null;
      answer: { ai_narrative: string | null; summary_points: string[] };
      meta: { neurons_used: number };
    };
    expect(fbJson.tier_used).toBe('tier_1_fts5');
    expect(fbJson.fallback_reason).toContain('neurons_reserve_protected');
    expect(fbJson.meta.neurons_used).toBe(0);
    expect(fbJson.answer.ai_narrative).toBeNull();
    expect(fbJson.answer.summary_points.length).toBeGreaterThan(0);
  });
});
