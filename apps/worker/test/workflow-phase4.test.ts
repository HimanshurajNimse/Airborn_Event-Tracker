import { describe, expect, it } from 'vitest';
import { app, runDispatcherWatchdog } from '../src/index';
import type { Env } from '../src/types';
import { createTestD1Database } from './d1-local-harness';

function createEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: createTestD1Database({ seed: true }),
    APP_ENV: 'development',
    DEV_AUTH_ENABLED: 'true',
    SESSION_COOKIE_SECURE: 'false',
    INGEST_HMAC_SECRET: 'test-hmac-secret-airborn-v1-0123456789abcdef',
    TELEGRAM_WEBHOOK_SECRET: 'test-tg-webhook-secret-123',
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

describe('Phase 4 — Pipeline Kanban, Pitch Drafts, Public /submit, Telegram, .ics & Forecasts', () => {
  it('supports Pipeline Kanban CRUD, 409 duplicate guard, outreach logs, and single overdue reminder in 6h watchdog', async () => {
    const env = createEnv();
    const viewer = await loginAs(env, 'viewer@airborn.local');
    const planner = await loginAs(env, 'planner@airborn.local');

    // Viewer blocked from creating pipeline items
    const viewerBlock = await app.request(
      'http://localhost/api/v1/pipeline',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: viewer.cookie, 'X-CSRF-Token': viewer.csrf },
        body: JSON.stringify({ event_id: 'evt_nashik_trail_2027' }),
      },
      env,
    );
    expect(viewerBlock.status).toBe(403);

    // Clear seeded pipeline_items so we test fresh creation & duplicate 409 deterministically
    await env.DB.prepare('DELETE FROM pipeline_items').run();

    // Planner adds event to pipeline
    const createRes = await app.request(
      'http://localhost/api/v1/pipeline',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
        body: JSON.stringify({
          event_id: 'evt_nashik_trail_2027',
          stage: 'identified',
          next_action: 'Request 2027 apparel deck',
          next_action_due_utc: '2026-12-10T10:00:00.000Z',
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string };

    // Duplicate pipeline card for same event returns 409
    const dupRes = await app.request(
      'http://localhost/api/v1/pipeline',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
        body: JSON.stringify({ event_id: 'evt_nashik_trail_2027' }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);

    // Move stage + log manual outreach
    const patchRes = await app.request(
      `http://localhost/api/v1/pipeline/${created.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
        body: JSON.stringify({ stage: 'contacted', notes: 'Sent introductory email to organizer.' }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);

    const outreachRes = await app.request(
      'http://localhost/api/v1/outreach',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
        body: JSON.stringify({
          event_id: 'evt_nashik_trail_2027',
          pipeline_item_id: created.id,
          channel: 'email',
          summary: 'Emailed partnerships desk asking for finisher tee tier.',
          response_status: 'awaiting_reply',
        }),
      },
      env,
    );
    expect(outreachRes.status).toBe(201);

    // Watchdog reminds overdue action ONCE (second tick does not re-notify)
    const now = new Date('2026-12-20T12:00:00.000Z');
    const tick1 = await runDispatcherWatchdog(env, now);
    expect(tick1.overdue_pipeline_reminded).toBe(1);
    const tick2 = await runDispatcherWatchdog(env, now);
    expect(tick2.overdue_pipeline_reminded).toBe(0);
  });

  it('generates grounded deterministic pitch drafts with source citations and tracks human review status', async () => {
    const env = createEnv();
    const planner = await loginAs(env, 'planner@airborn.local');

    const res = await app.request(
      'http://localhost/api/v1/pitches',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
        body: JSON.stringify({
          event_id: 'evt_nashik_trail_2027',
          template_key: 'apparel_partner_intro',
          offer_summary: 'Supply technical finisher tees and volunteer crew apparel for the 2027 edition.',
        }),
      },
      env,
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      draft: {
        id: string;
        is_ai_polished: boolean;
        review_status: string;
        generated_body: string;
        sourced_stats: Array<{ fact: string; source_url: string }>;
      };
    };
    expect(json.draft.is_ai_polished).toBe(false);
    expect(json.draft.review_status).toBe('draft');
    expect(json.draft.sourced_stats.length).toBeGreaterThan(0);
    expect(json.draft.generated_body).toContain('Nashik Vineyard Trail');

    // Planner marks draft as reviewed
    const reviewRes = await app.request(
      `http://localhost/api/v1/pitches/${json.draft.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
        body: JSON.stringify({ review_status: 'reviewed' }),
      },
      env,
    );
    expect(reviewRes.status).toBe(200);
  });

  it('protects public /submit with honeypot + DPDP consent + moderation queue before publishing', async () => {
    const env = createEnv();
    const planner = await loginAs(env, 'planner@airborn.local');

    // 1. Honeypot filled -> silent 202 with ZERO new database rows created
    const subCountBeforeBot = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM submissions').first<{ cnt: number }>();
    const botRes = await app.request(
      'http://localhost/api/v1/submissions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_title: 'Bot Spam Marathon 2027',
          city: 'Pune',
          category: 'Running',
          organizer_name: 'Spam Co',
          business_email: 'spam@bot.example',
          consent_dpdp: true,
          website_hp: 'http://spam-bot.invalid',
        }),
      },
      env,
    );
    expect(botRes.status).toBe(202);
    const subCountAfterBot = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM submissions').first<{ cnt: number }>();
    expect(subCountAfterBot?.cnt).toBe(subCountBeforeBot?.cnt);

    // 2. Valid public organizer submission -> pending moderation (never auto-published)
    const subRes = await app.request(
      'http://localhost/api/v1/submissions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
        body: JSON.stringify({
          event_title: 'Sahyadri Ridge Skyrun 2027',
          city: 'Nashik',
          venue_name: 'Anjaneri Base',
          start_date: '2027-08-15',
          category: 'Trail running',
          organizer_name: 'Sahyadri Trail Club',
          business_email: 'partnerships@sahyadritrail.org',
          website_url: 'https://sahyadritrail.org/skyrun-2027',
          sponsorship_package_details: 'Open for Official Apparel Partner and Finisher Jersey sponsorship.',
          consent_dpdp: true,
        }),
      },
      env,
    );
    expect(subRes.status).toBe(201);
    const subJson = (await subRes.json()) as { submission_id: string; moderation_status: string };
    expect(subJson.moderation_status).toBe('pending');

    // Must NOT appear in /api/v1/events before moderation approval
    const beforeApprove = await app.request(
      'http://localhost/api/v1/events?q=Sahyadri',
      { headers: { Cookie: planner.cookie } },
      env,
    );
    const beforeJson = (await beforeApprove.json()) as { events: Array<{ title: string }> };
    expect(beforeJson.events.map((e) => e.title)).not.toContain('Sahyadri Ridge Skyrun 2027');

    // 3. Planner approves -> atomically publishes event, organizer, FTS5 & sponsorship opportunity
    const modRes = await app.request(
      `http://localhost/api/v1/submissions/${subJson.submission_id}/moderate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
        body: JSON.stringify({ action: 'approve', review_notes: 'Verified official club website.' }),
      },
      env,
    );
    expect(modRes.status).toBe(200);
    const modJson = (await modRes.json()) as { published_event_id: string };
    expect(modJson.published_event_id).toBeTruthy();

    const afterApprove = await app.request(
      'http://localhost/api/v1/events?q=Anjaneri',
      { headers: { Cookie: planner.cookie } },
      env,
    );
    const afterJson = (await afterApprove.json()) as { events: Array<{ id: string; verification_status: string }> };
    expect(afterJson.events.some((e) => e.id === modJson.published_event_id && e.verification_status === 'organizer_submitted')).toBe(
      true,
    );
  });

  it('links Telegram via one-time code + secret webhook, and serves/revokes .ics calendar feeds', async () => {
    const env = createEnv();
    const viewer = await loginAs(env, 'viewer@airborn.local');

    // 1. Generate 1-time Telegram code
    const codeRes = await app.request(
      'http://localhost/api/v1/telegram/link-code',
      {
        method: 'POST',
        headers: { Cookie: viewer.cookie, 'X-CSRF-Token': viewer.csrf },
      },
      env,
    );
    expect(codeRes.status).toBe(200);
    const { link_code } = (await codeRes.json()) as { link_code: string };
    expect(link_code).toMatch(/^AIRBORN-/);

    // Reject webhook with wrong secret
    const badWebhook = await app.request(
      'http://localhost/api/v1/telegram/webhook',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret' },
        body: JSON.stringify({ message: { text: `/start ${link_code}`, chat: { id: 998877, username: 'rohan_run' } } }),
      },
      env,
    );
    expect(badWebhook.status).toBe(401);

    // Valid webhook binds chat_id
    const goodWebhook = await app.request(
      'http://localhost/api/v1/telegram/webhook',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'test-tg-webhook-secret-123',
        },
        body: JSON.stringify({ message: { text: `/start ${link_code}`, chat: { id: 998877, username: 'rohan_run' } } }),
      },
      env,
    );
    expect(goodWebhook.status).toBe(200);
    const statusRes = await app.request(
      'http://localhost/api/v1/telegram/status',
      { headers: { Cookie: viewer.cookie } },
      env,
    );
    const statusJson = (await statusRes.json()) as { link: { is_active: boolean; telegram_username: string } };
    expect(statusJson.link.is_active).toBe(true);
    expect(statusJson.link.telegram_username).toBe('rohan_run');

    // 2. Create revocable .ics calendar token & fetch RFC 5545 VCALENDAR
    const calRes = await app.request(
      'http://localhost/api/v1/calendar/tokens',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: viewer.cookie, 'X-CSRF-Token': viewer.csrf },
        body: JSON.stringify({ filter_prefs: { interested: true, deadlines: true, pipeline_actions: true } }),
      },
      env,
    );
    expect(calRes.status).toBe(201);
    const calJson = (await calRes.json()) as { id: string; feed_path: string };

    const icsRes = await app.request(`http://localhost${calJson.feed_path}`, {}, env);
    expect(icsRes.status).toBe(200);
    expect(icsRes.headers.get('Content-Type')).toContain('text/calendar');
    const icsBody = await icsRes.text();
    expect(icsBody).toContain('BEGIN:VCALENDAR');
    expect(icsBody).toContain('BEGIN:VEVENT');

    // Revoke token -> immediate 401
    const revokeRes = await app.request(
      `http://localhost/api/v1/calendar/tokens/${calJson.id}`,
      {
        method: 'DELETE',
        headers: { Cookie: viewer.cookie, 'X-CSRF-Token': viewer.csrf },
      },
      env,
    );
    expect(revokeRes.status).toBe(200);

    const revokedIcs = await app.request(`http://localhost${calJson.feed_path}`, {}, env);
    expect(revokedIcs.status).toBe(401);
  });

  it('generates Forecast (inferred) series records from past editions without fabricating confirmed dates', async () => {
    const env = createEnv();
    const planner = await loginAs(env, 'planner@airborn.local');

    // Mark an existing event as a completed 2023-10-15 edition to verify rollover always lands in the future (2027+)
    await env.DB.prepare(
      `UPDATE events SET start_at_utc = '2023-10-15T00:30:00.000Z', status = 'completed' WHERE id = 'evt_nashik_trail_2027'`,
    ).run();

    const refreshRes = await app.request(
      'http://localhost/api/v1/forecasts/refresh',
      {
        method: 'POST',
        headers: { Cookie: planner.cookie, 'X-CSRF-Token': planner.csrf },
      },
      env,
    );
    expect(refreshRes.status).toBe(200);
    const refreshJson = (await refreshRes.json()) as { series_upserted: number; forecast_events_created: number };
    expect(refreshJson.series_upserted).toBeGreaterThanOrEqual(1);
    expect(refreshJson.forecast_events_created).toBeGreaterThanOrEqual(1);

    const listRes = await app.request(
      'http://localhost/api/v1/forecasts',
      { headers: { Cookie: planner.cookie } },
      env,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      series: Array<{ series_name: string }>;
      forecast_events: Array<{ status: string; start_at_utc: string }>;
    };
    expect(listJson.series.length).toBeGreaterThanOrEqual(1);
    expect(listJson.forecast_events.every((e) => e.status === 'forecast_inferred')).toBe(true);
    expect(listJson.forecast_events.every((e) => new Date(e.start_at_utc).getTime() > Date.now())).toBe(true);
  });
});
