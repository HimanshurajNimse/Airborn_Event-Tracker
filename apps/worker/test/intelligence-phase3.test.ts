import { describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { computeDeterministicScore, type ScoreInputContext } from '../src/scoring/engine';
import type { Env } from '../src/types';
import { createTestD1Database } from './d1-local-harness';

function createEnv(): Env {
  return {
    DB: createTestD1Database({ seed: true }),
    APP_ENV: 'development',
    DEV_AUTH_ENABLED: 'true',
    SESSION_COOKIE_SECURE: 'false',
    INGEST_HMAC_SECRET: 'test-hmac-secret-phase3-0123456789abcdef',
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

function baseScoreCtx(): ScoreInputContext {
  return {
    eventId: 'evt_unit_test',
    city: 'Nashik',
    categories: ['Trail running', 'Running'],
    title: 'Nashik Trail Half Marathon 2027',
    descriptionExtract: 'Timed trail marathon seeking official apparel partner.',
    status: 'confirmed',
    completenessRatio: 0.9,
    sourceCount: 1,
    verificationStatus: 'verified',
    startAtUtc: '2027-02-20T00:30:00.000Z',
    registrationDeadlineUtc: '2027-02-01T18:29:00.000Z',
    organizerCredibility: 85,
    organizerHasContact: true,
    opportunities: [
      {
        opportunity_type: 'apparel_partner',
        evidence_class: 'confirmed_availability',
        confidence: 92,
        verification_status: 'verified',
      },
    ],
    feedbackSignals: [],
    categoryFeedbackSignals: [],
    configuredCities: ['Nashik', 'Mumbai', 'Pune'],
    priorityCategories: ['Running', 'Trail running'],
    priorityOpportunityTypes: ['apparel_partner'],
    brandKeywords: ['trail', 'marathon', 'apparel'],
  };
}

describe('Phase 3 Intelligence — Bayesian Shrinkage, Weights, Feedback, Sponsorship & DPDP', () => {
  it('applies Bayesian shrinkage (k=5), 90-day decay, gentle category dampening, and excludes rejected evidence', async () => {
    const now = new Date('2026-12-19T00:00:00.000Z');
    const cold = await computeDeterministicScore(baseScoreCtx(), now);
    expect(cold.breakdown.relevance_components.planner_interest).toBe(15);

    const boosted = await computeDeterministicScore(
      {
        ...baseScoreCtx(),
        feedbackSignals: [{ numeric_weight: 98, created_at: now.toISOString() }],
      },
      now,
    );
    expect(boosted.breakdown.relevance_components.planner_interest!).toBeGreaterThan(
      cold.breakdown.relevance_components.planner_interest!,
    );
    expect(boosted.overall_score).toBeGreaterThan(cold.overall_score);

    // One rejection on another event in the same category must NEVER collapse the category
    const singleCategoryRejection = await computeDeterministicScore(
      {
        ...baseScoreCtx(),
        categoryFeedbackSignals: [{ numeric_weight: 18, created_at: now.toISOString() }],
      },
      now,
    );
    const drop = cold.overall_score - singleCategoryRejection.overall_score;
    expect(drop).toBeGreaterThan(0);
    expect(drop).toBeLessThan(2);
    expect(singleCategoryRejection.priority_band).not.toBe('P4');

    // 180-day-old rejection has strictly smaller impact than fresh rejection
    const oldRejectionDate = new Date(now.getTime() - 180 * 86_400_000).toISOString();
    const staleCategoryRejection = await computeDeterministicScore(
      {
        ...baseScoreCtx(),
        categoryFeedbackSignals: [{ numeric_weight: 18, created_at: oldRejectionDate }],
      },
      now,
    );
    expect(staleCategoryRejection.overall_score).toBeGreaterThan(singleCategoryRejection.overall_score);

    // Rejected sponsorship evidence must not boost sponsorship_score
    const rejectedOppScore = await computeDeterministicScore(
      {
        ...baseScoreCtx(),
        opportunities: [
          {
            opportunity_type: 'apparel_partner',
            evidence_class: 'confirmed_availability',
            confidence: 92,
            verification_status: 'rejected',
          },
        ],
      },
      now,
    );
    expect(rejectedOppScore.sponsorship_score).toBeLessThan(cold.sponsorship_score);
  });

  it('validates custom scoring_weights and invalidates inputs_hash cache only when inputs change', async () => {
    const env = createEnv();
    const admin = await loginAs(env, 'admin@airborn.local');

    // Invalid weights (sum = 90) must be rejected with 422
    const badRes = await app.request(
      'http://localhost/api/v1/preferences',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: admin.cookie,
          'X-CSRF-Token': admin.csrf,
        },
        body: JSON.stringify({
          scoring_weights: {
            version: 'v1.2.0',
            overallBlend: { relevance: 0.6, sponsorship: 0.4 },
            relevance: {
              plannerInterest: 20,
              brandFit: 25,
              audienceRelevance: 20,
              location: 15,
              organizerCredibility: 10,
            },
            sponsorship: {
              evidenceStrength: 40,
              opportunityTypeFit: 25,
              contactability: 20,
              timingLeadTime: 15,
            },
            shrinkageK: 5,
            lowConfidenceThreshold: 60,
          },
        }),
      },
      env,
    );
    expect(badRes.status).toBe(422);

    // Seed initial cached score on read
    const firstRead = await app.request(
      'http://localhost/api/v1/events/evt_nashik_trail_2027',
      { headers: { Cookie: admin.cookie } },
      env,
    );
    expect(firstRead.status).toBe(200);
    const firstJson = (await firstRead.json()) as {
      event: { score: { overall_score: number; scoring_version: string } };
      meta: { score_rows_written: number };
    };
    expect(firstJson.meta.score_rows_written).toBeGreaterThan(0);

    // Immediate repeat read with unchanged inputs must write 0 score rows
    const repeatRead = await app.request(
      'http://localhost/api/v1/events/evt_nashik_trail_2027',
      { headers: { Cookie: admin.cookie } },
      env,
    );
    const repeatJson = (await repeatRead.json()) as { meta: { score_rows_written: number } };
    expect(repeatJson.meta.score_rows_written).toBe(0);

    // Valid custom weights change score and trigger cache refresh on next read
    const goodRes = await app.request(
      'http://localhost/api/v1/preferences',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: admin.cookie,
          'X-CSRF-Token': admin.csrf,
        },
        body: JSON.stringify({
          scoring_weights: {
            version: 'v1.2.0',
            overallBlend: { relevance: 0.4, sponsorship: 0.6 },
            relevance: {
              plannerInterest: 10,
              brandFit: 35,
              audienceRelevance: 20,
              location: 20,
              organizerCredibility: 15,
            },
            sponsorship: {
              evidenceStrength: 50,
              opportunityTypeFit: 20,
              contactability: 15,
              timingLeadTime: 15,
            },
            shrinkageK: 4,
            lowConfidenceThreshold: 60,
          },
        }),
      },
      env,
    );
    expect(goodRes.status).toBe(200);

    const afterWeightsRead = await app.request(
      'http://localhost/api/v1/events/evt_nashik_trail_2027',
      { headers: { Cookie: admin.cookie } },
      env,
    );
    const afterJson = (await afterWeightsRead.json()) as {
      event: { score: { overall_score: number; scoring_version: string } };
      meta: { score_rows_written: number };
    };
    expect(afterJson.event.score.scoring_version).toBe('v1.2.0');
    expect(afterJson.event.score.overall_score).not.toBe(firstJson.event.score.overall_score);
    expect(afterJson.meta.score_rows_written).toBeGreaterThan(0);

    // Second read after refresh writes 0 rows again
    const cachedAgain = await app.request(
      'http://localhost/api/v1/events/evt_nashik_trail_2027',
      { headers: { Cookie: admin.cookie } },
      env,
    );
    const cachedAgainJson = (await cachedAgain.json()) as { meta: { score_rows_written: number } };
    expect(cachedAgainJson.meta.score_rows_written).toBe(0);
  });

  it('enforces RBAC on feedback, records audit logs, and keeps all events visible in /api/v1/recommendations', async () => {
    const env = createEnv();
    const viewer = await loginAs(env, 'viewer@airborn.local');
    const planner = await loginAs(env, 'planner@airborn.local');
    const admin = await loginAs(env, 'admin@airborn.local');

    // Viewer forbidden
    const viewerFb = await app.request(
      'http://localhost/api/v1/events/evt_nashik_trail_2027/feedback',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrf,
        },
        body: JSON.stringify({ signal: 'high_priority' }),
      },
      env,
    );
    expect(viewerFb.status).toBe(403);

    // Planner posts high_priority feedback
    const plannerFb = await app.request(
      'http://localhost/api/v1/events/evt_nashik_trail_2027/feedback',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: planner.cookie,
          'X-CSRF-Token': planner.csrf,
        },
        body: JSON.stringify({ signal: 'high_priority', reason: 'Strong Nashik apparel fit' }),
      },
      env,
    );
    expect(plannerFb.status).toBe(201);
    const fbJson = (await plannerFb.json()) as {
      event: { feedback_summary: { count: number; latest_signal: string } };
    };
    expect(fbJson.event.feedback_summary.count).toBe(1);
    expect(fbJson.event.feedback_summary.latest_signal).toBe('high_priority');

    // Mark another event not_relevant — must stay visible in recommendations
    const nrFb = await app.request(
      'http://localhost/api/v1/events/evt_pune_duathlon_2027/feedback',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: planner.cookie,
          'X-CSRF-Token': planner.csrf,
        },
        body: JSON.stringify({ signal: 'not_relevant', reason: 'Cycling-heavy format' }),
      },
      env,
    );
    expect(nrFb.status).toBe(201);

    const recRes = await app.request(
      'http://localhost/api/v1/recommendations?limit=10',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(recRes.status).toBe(200);
    const recJson = (await recRes.json()) as {
      recommendations: Array<{ id: string; recommendation_reasons: string[] }>;
      total: number;
    };
    expect(recJson.total).toBe(4);
    expect(recJson.recommendations.some((r) => r.id === 'evt_pune_duathlon_2027')).toBe(true);
    const topNashik = recJson.recommendations.find((r) => r.id === 'evt_nashik_trail_2027');
    expect(topNashik?.recommendation_reasons.some((r) => r.includes('planner feedback'))).toBe(true);

    // Audit ledger contains feedback records
    const auditRes = await app.request(
      'http://localhost/api/v1/admin/audit-logs',
      { headers: { Cookie: admin.cookie } },
      env,
    );
    const auditJson = (await auditRes.json()) as { logs: Array<{ action: string }> };
    expect(auditJson.logs.some((l) => l.action === 'event.feedback_recorded')).toBe(true);
  });

  it('filters /api/v1/sponsorship, enforces verify RBAC, and lowers score when evidence is rejected', async () => {
    const env = createEnv();
    const viewer = await loginAs(env, 'viewer@airborn.local');
    const planner = await loginAs(env, 'planner@airborn.local');
    const admin = await loginAs(env, 'admin@airborn.local');

    const listRes = await app.request(
      'http://localhost/api/v1/sponsorship?city=Nashik&evidence_class=confirmed_availability',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      opportunities: Array<{ id: string; historical_sponsors: string[] }>;
      featured: { id: string } | null;
    };
    expect(listJson.opportunities).toHaveLength(1);
    expect(listJson.opportunities[0]!.id).toBe('opp_01');
    expect(listJson.opportunities[0]!.historical_sponsors).toContain('Fast&Up India (2026 Hydration Partner)');
    expect(listJson.featured?.id).toBe('opp_01');

    // Viewer blocked from PATCH
    const viewerPatch = await app.request(
      'http://localhost/api/v1/sponsorship/opp_03',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrf,
        },
        body: JSON.stringify({ verification_status: 'verified' }),
      },
      env,
    );
    expect(viewerPatch.status).toBe(403);

    // Planner verifies opp_03
    const verifyRes = await app.request(
      'http://localhost/api/v1/sponsorship/opp_03',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: planner.cookie,
          'X-CSRF-Token': planner.csrf,
        },
        body: JSON.stringify({ verification_status: 'verified' }),
      },
      env,
    );
    expect(verifyRes.status).toBe(200);

    // Measure evt_nashik_trail_2027 sponsorship score before & after rejecting opp_01
    const beforeEv = await app.request(
      'http://localhost/api/v1/events/evt_nashik_trail_2027',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    const beforeJson = (await beforeEv.json()) as { event: { score: { sponsorship_score: number } } };

    const rejectRes = await app.request(
      'http://localhost/api/v1/sponsorship/opp_01',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: planner.cookie,
          'X-CSRF-Token': planner.csrf,
        },
        body: JSON.stringify({ verification_status: 'rejected' }),
      },
      env,
    );
    expect(rejectRes.status).toBe(200);

    const afterEv = await app.request(
      'http://localhost/api/v1/events/evt_nashik_trail_2027',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    const afterJson = (await afterEv.json()) as { event: { score: { sponsorship_score: number } } };
    expect(afterJson.event.score.sponsorship_score).toBeLessThan(beforeJson.event.score.sponsorship_score);

    const auditRes = await app.request(
      'http://localhost/api/v1/admin/audit-logs',
      { headers: { Cookie: admin.cookie } },
      env,
    );
    const auditJson = (await auditRes.json()) as { logs: Array<{ action: string }> };
    expect(auditJson.logs.some((l) => l.action === 'sponsorship.verification_updated')).toBe(true);
  });

  it('lists organizers with DPDP metadata and performs PII-free audited redaction (admin only)', async () => {
    const env = createEnv();
    const viewer = await loginAs(env, 'viewer@airborn.local');
    const planner = await loginAs(env, 'planner@airborn.local');
    const admin = await loginAs(env, 'admin@airborn.local');

    const orgListRes = await app.request(
      'http://localhost/api/v1/organizers',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    expect(orgListRes.status).toBe(200);
    const orgListJson = (await orgListRes.json()) as {
      organizers: Array<{
        id: string;
        event_count: number;
        public_business_email: string | null;
        public_business_phone: string | null;
        phone_source_url: string | null;
        phone_permitted_whatsapp: boolean;
        retention_expires_at: string | null;
      }>;
    };
    const godavari = orgListJson.organizers.find((o) => o.id === 'org_godavari_endurance');
    expect(godavari).toBeTruthy();
    expect(godavari!.event_count).toBeGreaterThanOrEqual(2);
    expect(godavari!.public_business_email).toBe('partnerships@nashikrunners.example.org');
    expect(godavari!.phone_permitted_whatsapp).toBe(true);
    expect(godavari!.retention_expires_at).toBeTruthy();

    // Planner forbidden
    const plannerDel = await app.request(
      'http://localhost/api/v1/organizers/org_godavari_endurance/personal-data',
      {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: planner.cookie,
          'X-CSRF-Token': planner.csrf,
        },
        body: JSON.stringify({ reason: 'Should fail for planner' }),
      },
      env,
    );
    expect(plannerDel.status).toBe(403);

    // Admin redacts contact data
    const adminDel = await app.request(
      'http://localhost/api/v1/organizers/org_godavari_endurance/personal-data',
      {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: admin.cookie,
          'X-CSRF-Token': admin.csrf,
        },
        body: JSON.stringify({ reason: 'DPDP Act 2023 erasure request verified' }),
      },
      env,
    );
    expect(adminDel.status).toBe(200);

    // Confirm fields are redacted
    const afterRes = await app.request(
      'http://localhost/api/v1/organizers?city=Nashik',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    const afterJson = (await afterRes.json()) as {
      organizers: Array<{
        id: string;
        public_business_email: string | null;
        public_business_phone: string | null;
        phone_source_url: string | null;
        phone_permitted_whatsapp: boolean;
      }>;
    };
    const redacted = afterJson.organizers.find((o) => o.id === 'org_godavari_endurance');
    expect(redacted!.public_business_email).toBeNull();
    expect(redacted!.public_business_phone).toBeNull();
    expect(redacted!.phone_source_url).toBeNull();
    expect(redacted!.phone_permitted_whatsapp).toBe(false);

    // Audit log records action WITHOUT leaking deleted email or phone
    const auditRes = await app.request(
      'http://localhost/api/v1/admin/audit-logs',
      { headers: { Cookie: admin.cookie } },
      env,
    );
    const auditJson = (await auditRes.json()) as { logs: Array<{ action: string; metadata_json: string }> };
    const redactionLog = auditJson.logs.find((l) => l.action === 'organizer.dpdp_personal_data_redacted');
    expect(redactionLog).toBeTruthy();
    expect(redactionLog!.metadata_json).not.toContain('partnerships@nashikrunners.example.org');
    expect(redactionLog!.metadata_json).not.toContain('+919822001122');
  });

  it('marks past 2026 events completed via internet verifier and hides them from default upcoming discovery', async () => {
    const env = createEnv();
    const viewer = await loginAs(env, 'viewer@airborn.local');
    const planner = await loginAs(env, 'planner@airborn.local');

    // Insert a past 2026 event row directly to verify lifecycle demotion & default upcoming filter
    await env.DB.prepare(
      `INSERT INTO events (
         id, external_key, title, normalized_stem, city, start_at_utc, status,
         is_conflicting, primary_url, completeness_ratio, source_count, verification_status, created_at, updated_at
       ) VALUES (
         'evt_past_2026_test', 'nashik-mvp-2026', 'Nashik MVP Marathon 2026', 'nashik mvp marathon',
         'Nashik', '2026-01-07T00:30:00.000Z', 'confirmed', 0,
         'https://nashikrunners.example.org/2026', 0.7, 1, 'unverified',
         '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'
       )`,
    ).run();

    // Viewer forbidden from running internet verifier
    const viewerVerify = await app.request(
      'http://localhost/api/v1/events/evt_past_2026_test/verify-internet',
      {
        method: 'POST',
        headers: { Cookie: viewer.cookie, 'X-CSRF-Token': viewer.csrf },
      },
      env,
    );
    expect(viewerVerify.status).toBe(403);

    // Planner triggers internet verification -> automatically marks Jan 2026 event as 'completed'
    const verifyRes = await app.request(
      'http://localhost/api/v1/events/evt_past_2026_test/verify-internet',
      {
        method: 'POST',
        headers: { Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
      },
      env,
    );
    expect(verifyRes.status).toBe(200);
    const verifyJson = (await verifyRes.json()) as { verification: { status: string } };
    expect(verifyJson.verification.status).toBe('completed');

    // Default /api/v1/events hides completed past 2026 editions
    const defaultEventsRes = await app.request(
      'http://localhost/api/v1/events',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    const defaultEventsJson = (await defaultEventsRes.json()) as { events: Array<{ id: string }> };
    expect(defaultEventsJson.events.some((e) => e.id === 'evt_past_2026_test')).toBe(false);

    // Explicit ?status=completed filter still allows inspecting past editions on demand
    const completedRes = await app.request(
      'http://localhost/api/v1/events?status=completed',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    const completedJson = (await completedRes.json()) as { events: Array<{ id: string }> };
    expect(completedJson.events.some((e) => e.id === 'evt_past_2026_test')).toBe(true);
  });
});
