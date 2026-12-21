import {
  CreateAllowlistUserSchema,
  CreateSourceRegistrySchema,
  DEFAULT_CATEGORIES,
  DEFAULT_CITIES,
  DEFAULT_SCORING_WEIGHTS,
  DevLoginRequestSchema,
  DpdpRedactionSchema,
  FEEDBACK_SIGNAL_WEIGHTS,
  FeedbackRequestSchema,
  ManualUrlDiscoverySchema,
  OAuthLoginRequestSchema,
  OnboardingSeedSchema,
  ScoringWeightsSchema,
  SourceRegistryPatchSchema,
  SponsorshipVerifyPatchSchema,
  UserRolePatchSchema,
  type ScoringWeightsConfig,
} from '@airborn/shared';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { exchangeOAuthCode } from './auth/oauth';
import {
  buildSessionCookie,
  createSessionForAllowlistedEmail,
  csrfProtectionMiddleware,
  requireRole,
  sessionAuthMiddleware,
} from './auth/session';
import { evaluateCrawlerWriteGate, getQuotaSnapshot, recordQuotaUsage } from './governor/quota';
import { handleSignedIngest } from './ingest/handler';
import { writeAuditLog } from './lib/audit';
import { generateId, verifyIngestHmac } from './lib/crypto';
import { registerPhase4Routes } from './phase4/routes';
import { registerPhase5Routes } from './phase5/assistant';
import { computeDeterministicScore } from './scoring/engine';
import type { AppContext, Env } from './types';

export const app = new Hono<AppContext>();

// 1. Request ID, Security Headers & Quota Request Metering
app.use('*', async (c, next) => {
  const reqId = c.req.header('X-Request-Id') ?? generateId('req');
  c.set('requestId', reqId);
  await next();
  c.header('X-Request-Id', reqId);
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
});

app.use(
  '/api/*',
  cors({
    origin: (origin) => origin || 'http://localhost:5173',
    credentials: true,
    allowHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Request-Id'],
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  }),
);

app.use('/api/*', sessionAuthMiddleware);
app.use('/api/*', csrfProtectionMiddleware);

// Structured Global Error Handler
app.onError((err, c) => {
  return c.json(
    {
      error: {
        code: 'INTERNAL_ERROR',
        message: err.message || 'Unexpected error',
        request_id: c.get('requestId'),
      },
    },
    500,
  );
});

// --- PUBLIC & AUTH ENDPOINTS ---

app.get('/api/v1/health', (c) => {
  return c.json({
    ok: true,
    service: 'airborn-event-intelligence',
    version: '1.1.0',
    features: {
      dev_auth: c.env.APP_ENV === 'development' && c.env.DEV_AUTH_ENABLED === 'true',
      ai_enabled: c.env.AI_ENABLED === 'true',
      vectorize_enabled: c.env.VECTORIZE_ENABLED === 'true',
      telegram_enabled: c.env.TELEGRAM_ENABLED === 'true',
      turnstile_enabled: c.env.TURNSTILE_ENABLED === 'true',
    },
    request_id: c.get('requestId'),
  });
});

app.get('/api/v1/auth/providers', async (c) => {
  const isDevAuth = c.env.APP_ENV === 'development' && c.env.DEV_AUTH_ENABLED === 'true';
  let devUsers: Array<{ email: string; name: string; role: string }> = [];
  if (isDevAuth) {
    const res = await c.env.DB.prepare(
      'SELECT email, name, role FROM users WHERE is_allowlisted = 1 AND deleted_at IS NULL ORDER BY role ASC',
    ).all<{ email: string; name: string; role: string }>();
    devUsers = res.results ?? [];
  }
  return c.json({
    providers: {
      google: Boolean(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET),
      github: Boolean(c.env.GITHUB_CLIENT_ID && c.env.GITHUB_CLIENT_SECRET),
      dev_local: isDevAuth,
    },
    google_client_id: c.env.GOOGLE_CLIENT_ID || null,
    github_client_id: c.env.GITHUB_CLIENT_ID || null,
    dev_allowlist_preview: devUsers,
  });
});

app.post('/api/v1/auth/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const isDevAuth = c.env.APP_ENV === 'development' && c.env.DEV_AUTH_ENABLED === 'true';

  if (body && typeof body === 'object' && 'email' in body && !('provider' in body)) {
    if (!isDevAuth) {
      return c.json(
        {
          error: {
            code: 'DEV_AUTH_DISABLED',
            message: 'Direct email dev sign-in is disabled outside local development.',
            request_id: c.get('requestId'),
          },
        },
        403,
      );
    }
    const parsed = DevLoginRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Valid email required', request_id: c.get('requestId') } },
        400,
      );
    }
    const sessionRes = await createSessionForAllowlistedEmail({
      c,
      email: parsed.data.email,
      provider: 'dev_local',
    });
    if (!sessionRes.ok) {
      return c.json(
        { error: { code: 'ALLOWLIST_DENIED', message: sessionRes.error, request_id: c.get('requestId') } },
        403,
      );
    }
    c.header('Set-Cookie', sessionRes.cookieHeader);
    return c.json({
      user: sessionRes.user,
      csrf_token: sessionRes.csrfToken,
      request_id: c.get('requestId'),
    });
  }

  const oauthParsed = OAuthLoginRequestSchema.safeParse(body);
  if (!oauthParsed.success) {
    return c.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Expected OAuth { provider, code, redirect_uri } payload.',
          request_id: c.get('requestId'),
        },
      },
      400,
    );
  }

  const profile = await exchangeOAuthCode({
    env: c.env,
    provider: oauthParsed.data.provider,
    code: oauthParsed.data.code,
    redirectUri: oauthParsed.data.redirect_uri,
  });

  const sessionRes = await createSessionForAllowlistedEmail({
    c,
    email: profile.email,
    provider: profile.provider,
    displayName: profile.name,
    avatarUrl: profile.avatarUrl,
  });
  if (!sessionRes.ok) {
    return c.json(
      { error: { code: 'ALLOWLIST_DENIED', message: sessionRes.error, request_id: c.get('requestId') } },
      403,
    );
  }

  c.header('Set-Cookie', sessionRes.cookieHeader);
  return c.json({
    user: sessionRes.user,
    csrf_token: sessionRes.csrfToken,
    request_id: c.get('requestId'),
  });
});

app.post('/api/v1/auth/logout', async (c) => {
  const sessionId = c.get('sessionId');
  const user = c.get('user');
  if (sessionId) {
    await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), sessionId)
      .run();
    await writeAuditLog(c.env.DB, {
      actorUserId: user?.id ?? null,
      action: 'auth.logout',
      targetType: 'session',
      targetId: sessionId,
      requestId: c.get('requestId'),
    });
  }
  const secureCookie = c.env.SESSION_COOKIE_SECURE !== 'false';
  c.header('Set-Cookie', buildSessionCookie('', secureCookie, 0));
  return c.json({ ok: true, request_id: c.get('requestId') });
});

app.get('/api/v1/auth/me', (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json(
      { error: { code: 'UNAUTHENTICATED', message: 'Not signed in', request_id: c.get('requestId') } },
      401,
    );
  }
  return c.json({
    user,
    csrf_token: c.get('csrfToken'),
    request_id: c.get('requestId'),
  });
});

// --- HMAC SIGNED CRAWLER INGEST & APPROVED SOURCE MANIFEST ---

app.post('/api/v1/ingest', handleSignedIngest);

app.get('/api/v1/crawler/sources', async (c) => {
  const verification = await verifyIngestHmac({
    secret: c.env.INGEST_HMAC_SECRET,
    timestampHeader: c.req.header('X-Airborn-Timestamp'),
    signatureHeader: c.req.header('X-Airborn-Signature'),
    rawBody: '',
  });
  if (!verification.valid) {
    return c.json(
      {
        error: {
          code: 'INVALID_SIGNATURE',
          message: verification.reason ?? 'HMAC signature verification failed',
          request_id: c.get('requestId'),
        },
      },
      401,
    );
  }

  const [config, quotaSnapshot, res, cacheRes, verifyCandidatesRes] = await Promise.all([
    loadDynamicConfig(c.env.DB),
    getQuotaSnapshot(c.env.DB),
    c.env.DB.prepare(
      `SELECT id, name, base_url, url_pattern, cities_json, discovery_method,
              permission_status, is_enabled, priority_tier, rate_limit_seconds
       FROM source_registry
       WHERE permission_status = 'approved' AND is_enabled = 1 AND discovery_method != 'submission'
       ORDER BY priority_tier ASC, id ASC`,
    ).all<{
      id: string;
      name: string;
      base_url: string;
      url_pattern: string;
      cities_json: string;
      discovery_method: string;
      permission_status: string;
      is_enabled: number;
      priority_tier: string;
      rate_limit_seconds: number;
    }>(),
    c.env.DB.prepare(
      `SELECT source_url, etag, last_modified, content_hash
       FROM event_sources
       WHERE content_hash IS NOT NULL AND content_hash NOT LIKE 'manual_%'
       ORDER BY fetched_at DESC
       LIMIT 300`,
    ).all<{
      source_url: string;
      etag: string | null;
      last_modified: string | null;
      content_hash: string;
    }>(),
    c.env.DB.prepare(
      `SELECT e.id, e.external_key, e.title, e.description_extract, e.city, e.venue_name,
              e.start_at_utc, e.end_at_utc, e.primary_url, e.registration_url, e.verification_status,
              COALESCE(
                (SELECT category FROM event_categories ec WHERE ec.event_id = e.id ORDER BY ec.is_primary DESC LIMIT 1),
                'Running'
              ) AS primary_category
       FROM events e
       WHERE e.deleted_at IS NULL AND e.status = 'confirmed'
       ORDER BY COALESCE(e.last_verified_at, '1970-01-01T00:00:00.000Z') ASC
       LIMIT 25`,
    ).all<{
      id: string;
      external_key: string;
      title: string;
      description_extract: string | null;
      city: string;
      venue_name: string | null;
      start_at_utc: string | null;
      end_at_utc: string | null;
      primary_url: string;
      registration_url: string | null;
      verification_status: string;
      primary_category: string;
    }>(),
  ]);

  const gate = evaluateCrawlerWriteGate(quotaSnapshot);
  const seenUrls = new Set<string>();
  const conditionalCache: Array<{
    url: string;
    etag: string | null;
    last_modified: string | null;
    content_hash: string;
  }> = [];
  for (const row of cacheRes.results ?? []) {
    if (!row.source_url || seenUrls.has(row.source_url)) continue;
    seenUrls.add(row.source_url);
    conditionalCache.push({
      url: row.source_url,
      etag: row.etag,
      last_modified: row.last_modified,
      content_hash: row.content_hash,
    });
  }

  return c.json({
    quota_gate: {
      allowed: gate.allowed,
      defer_low_priority_only: gate.deferLowPriorityOnly,
      state: quotaSnapshot.metrics.d1_writes.state,
      code: gate.code,
      message: gate.message,
      d1_writes_used: quotaSnapshot.metrics.d1_writes.used,
      d1_writes_limit: quotaSnapshot.metrics.d1_writes.limit,
      resets_at_utc: quotaSnapshot.resets_at_utc,
    },
    sources: (res.results ?? []).map((row) => ({
      ...row,
      cities: JSON.parse(row.cities_json || '[]') as string[],
      is_enabled: row.is_enabled === 1,
    })),
    conditional_cache: conditionalCache,
    events_to_verify: verifyCandidatesRes.results ?? [],
    configured_cities: config.cities,
    configured_categories: config.categories,
    request_id: c.get('requestId'),
  });
});

// --- PREFERENCES HELPER & ROUTES ---

function parseHistoricalSponsors(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => String(item).trim()).filter(Boolean);
  } catch {
    return [];
  }
}

async function loadDynamicConfig(db: D1Database) {
  const rows = await db
    .prepare(
      "SELECT key, value_json FROM preferences WHERE key IN ('cities', 'categories', 'brand_focus', 'scoring_weights', 'onboarding')",
    )
    .all<{ key: string; value_json: string }>();
  const map = new Map((rows.results ?? []).map((r) => [r.key, JSON.parse(r.value_json)]));
  const cities = (map.get('cities') as string[] | undefined) ?? [...DEFAULT_CITIES];
  const categories = (map.get('categories') as string[] | undefined) ?? [...DEFAULT_CATEGORIES];
  const brandFocus = (map.get('brand_focus') as {
    priority_categories?: string[];
    priority_opportunity_types?: string[];
    keywords?: string[];
  }) ?? {
    priority_categories: ['Running', 'Trail running', 'Functional fitness', 'Cycling', 'Endurance'],
    priority_opportunity_types: ['apparel_partner', 'merchandise_partner', 'fitness_partner', 'volunteer_apparel'],
    keywords: ['marathon', 'trail', 'hyrox', 'functional', 'cycling', 'triathlon', 'apparel'],
  };
  const parsedWeights = ScoringWeightsSchema.safeParse(map.get('scoring_weights'));
  const scoringWeights: ScoringWeightsConfig = parsedWeights.success
    ? parsedWeights.data
    : { ...DEFAULT_SCORING_WEIGHTS };
  const onboarding = (map.get('onboarding') as Record<string, unknown> | undefined) ?? null;
  return { cities, categories, brandFocus, scoringWeights, onboarding };
}

app.get('/api/v1/preferences', requireRole('viewer'), async (c) => {
  const rows = await c.env.DB.prepare('SELECT key, value_json, updated_at FROM preferences').all<{
    key: string;
    value_json: string;
    updated_at: string;
  }>();
  const prefs: Record<string, unknown> = {};
  for (const r of rows.results ?? []) {
    prefs[r.key] = JSON.parse(r.value_json);
  }
  return c.json({ preferences: prefs, request_id: c.get('requestId') });
});

app.patch('/api/v1/preferences', requireRole('admin'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Object body expected' } }, 400);
  }
  const allowedKeys = new Set(['cities', 'categories', 'brand_focus', 'scoring_weights', 'onboarding']);
  const nowIso = new Date().toISOString();
  const user = c.get('user')!;
  const stmts: D1PreparedStatement[] = [];

  for (const [key, val] of Object.entries(body)) {
    if (!allowedKeys.has(key)) continue;
    let valueToStore: unknown = val;
    if (key === 'scoring_weights') {
      const parsedWeights = ScoringWeightsSchema.safeParse(val);
      if (!parsedWeights.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: parsedWeights.error.issues[0]?.message || 'Invalid scoring weights configuration',
              details: parsedWeights.error.issues,
              request_id: c.get('requestId'),
            },
          },
          422,
        );
      }
      valueToStore = parsedWeights.data;
    } else if (key === 'onboarding') {
      const parsedOnboarding = OnboardingSeedSchema.safeParse(val);
      if (!parsedOnboarding.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: parsedOnboarding.error.issues[0]?.message || 'Invalid onboarding seed payload',
              details: parsedOnboarding.error.issues,
              request_id: c.get('requestId'),
            },
          },
          422,
        );
      }
      valueToStore = parsedOnboarding.data;
    }
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO preferences (key, value_json, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      ).bind(key, JSON.stringify(valueToStore), user.id, nowIso),
    );
  }
  if (stmts.length > 0) {
    await c.env.DB.batch(stmts);
    await writeAuditLog(c.env.DB, {
      actorUserId: user.id,
      action: 'preferences.updated',
      targetType: 'preferences',
      metadata: { keys: Object.keys(body) },
      requestId: c.get('requestId'),
    });
  }
  return c.json({ ok: true, request_id: c.get('requestId') });
});

// --- EVENTS & READ-CACHED SCORING ---

interface DbEventRow {
  id: string;
  external_key: string;
  cluster_id: string | null;
  series_id: string | null;
  title: string;
  normalized_stem: string;
  description_extract: string | null;
  city: string;
  venue_name: string | null;
  address: string | null;
  start_at_utc: string | null;
  end_at_utc: string | null;
  registration_opens_at_utc: string | null;
  registration_deadline_utc: string | null;
  status: string;
  is_conflicting: number;
  primary_url: string;
  registration_url: string | null;
  completeness_ratio: number;
  source_count: number;
  verification_status: string;
  last_verified_at: string | null;
}

async function hydrateAndScoreEvents(
  db: D1Database,
  opts: { cityFilter?: string | null; eventId?: string | null; eventIds?: string[] | null; limit?: number } = {},
) {
  const { cityFilter = null, eventId = null, eventIds: requestedIds = null, limit = 30 } = opts;
  const config = await loadDynamicConfig(db);
  if (requestedIds && requestedIds.length === 0) {
    return { events: [], rowsRead: 0, rowsWritten: 0, config };
  }
  const eventsQuery = eventId
    ? db.prepare('SELECT * FROM events WHERE deleted_at IS NULL AND id = ? LIMIT 1').bind(eventId)
    : requestedIds
      ? db
          .prepare(
            `SELECT * FROM events WHERE deleted_at IS NULL AND id IN (${requestedIds.map(() => '?').join(', ')})`,
          )
          .bind(...requestedIds)
      : cityFilter
      ? db
          .prepare(
            `SELECT * FROM events
             WHERE deleted_at IS NULL AND city = ?
             ORDER BY start_at_utc ASC
             LIMIT ?`,
          )
          .bind(cityFilter, limit)
      : db
          .prepare(
            `SELECT * FROM events
             WHERE deleted_at IS NULL
             ORDER BY start_at_utc ASC
             LIMIT ?`,
          )
          .bind(limit);

  const eventsRes = await eventsQuery.all<DbEventRow>();
  const eventRows = eventsRes.results ?? [];
  let rowsRead = eventsRes.meta?.rows_read ?? 0;
  let rowsWritten = 0;

  if (eventRows.length === 0) {
    return { events: [], rowsRead, rowsWritten, config };
  }

  const eventIds = eventRows.map((e) => e.id);
  const placeholders = eventIds.map(() => '?').join(', ');
  const feedbackCutoffIso = new Date(Date.now() - 180 * 86_400_000).toISOString();

  const batchResults = await db.batch([
    db.prepare(`SELECT event_id, category, is_primary FROM event_categories WHERE event_id IN (${placeholders})`).bind(...eventIds),
    db
      .prepare(
        `SELECT id, event_id, opportunity_type, evidence_class, evidence_text, source_url,
                historical_sponsors_json, confidence, verification_status, verified_by
         FROM sponsorship_opportunities
         WHERE deleted_at IS NULL AND event_id IN (${placeholders})`,
      )
      .bind(...eventIds),
    db
      .prepare(
        `SELECT eo.event_id, o.id AS organizer_id, o.name, o.credibility_score, o.public_business_email, o.public_business_phone, o.phone_permitted_whatsapp
         FROM event_organizers eo
         JOIN organizers o ON o.id = eo.organizer_id
         WHERE o.deleted_at IS NULL AND eo.event_id IN (${placeholders})`,
      )
      .bind(...eventIds),
    db
      .prepare(
        `SELECT id, event_id, user_id, signal, numeric_weight, reason, category_snapshot, city_snapshot, created_at
         FROM event_feedback
         WHERE created_at >= ?
         ORDER BY created_at DESC
         LIMIT 250`,
      )
      .bind(feedbackCutoffIso),
    db.prepare(`SELECT * FROM event_scores WHERE event_id IN (${placeholders})`).bind(...eventIds),
  ]);
  const [catsRes, oppsRes, orgsRes, fbRes, cachedScoresRes] = batchResults;

  for (const r of batchResults) {
    rowsRead += r?.meta?.rows_read ?? 0;
  }

  const catsByEvent = new Map<string, string[]>();
  for (const row of (catsRes?.results ?? []) as Array<{ event_id: string; category: string }>) {
    const list = catsByEvent.get(row.event_id) ?? [];
    list.push(row.category);
    catsByEvent.set(row.event_id, list);
  }

  const oppsByEvent = new Map<string, Array<Record<string, unknown>>>();
  for (const row of (oppsRes?.results ?? []) as Array<Record<string, unknown>>) {
    const eid = String(row.event_id);
    const list = oppsByEvent.get(eid) ?? [];
    list.push(row);
    oppsByEvent.set(eid, list);
  }

  const orgByEvent = new Map<string, Record<string, unknown>>();
  for (const row of (orgsRes?.results ?? []) as Array<Record<string, unknown>>) {
    orgByEvent.set(String(row.event_id), row);
  }

  interface DbFeedbackRow {
    id: string;
    event_id: string;
    user_id: string;
    signal: string;
    numeric_weight: number;
    reason: string | null;
    category_snapshot: string | null;
    city_snapshot: string | null;
    created_at: string;
  }

  const fbByEvent = new Map<string, DbFeedbackRow[]>();
  const fbByCategory = new Map<string, DbFeedbackRow[]>();
  for (const row of (fbRes?.results ?? []) as DbFeedbackRow[]) {
    const list = fbByEvent.get(row.event_id) ?? [];
    list.push(row);
    fbByEvent.set(row.event_id, list);
    if (row.category_snapshot) {
      const catKey = row.category_snapshot.toLowerCase();
      const catList = fbByCategory.get(catKey) ?? [];
      catList.push(row);
      fbByCategory.set(catKey, catList);
    }
  }

  const cachedByEvent = new Map<string, Record<string, unknown>>();
  for (const row of (cachedScoresRes?.results ?? []) as Array<Record<string, unknown>>) {
    cachedByEvent.set(String(row.event_id), row);
  }

  const scoreWriteStmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();
  const enriched = [];

  for (const ev of eventRows) {
    const eventId = String(ev.id);
    const categories = catsByEvent.get(eventId) ?? [];
    const opps = oppsByEvent.get(eventId) ?? [];
    const org = orgByEvent.get(eventId);
    const directFbs = fbByEvent.get(eventId) ?? [];
    const seenCatFbIds = new Set<string>();
    const categoryFbs: DbFeedbackRow[] = [];
    for (const cat of categories) {
      for (const row of fbByCategory.get(cat.toLowerCase()) ?? []) {
        if (row.event_id !== eventId && !seenCatFbIds.has(row.id)) {
          seenCatFbIds.add(row.id);
          categoryFbs.push(row);
        }
      }
    }

    const computed = await computeDeterministicScore({
      eventId,
      city: String(ev.city),
      categories,
      title: String(ev.title),
      descriptionExtract: (ev.description_extract as string | null) ?? null,
      status: String(ev.status),
      completenessRatio: Number(ev.completeness_ratio ?? 0),
      sourceCount: Number(ev.source_count ?? 1),
      verificationStatus: String(ev.verification_status ?? 'unverified'),
      startAtUtc: (ev.start_at_utc as string | null) ?? null,
      registrationDeadlineUtc: (ev.registration_deadline_utc as string | null) ?? null,
      organizerCredibility: org?.credibility_score !== null && org?.credibility_score !== undefined ? Number(org.credibility_score) : null,
      organizerHasContact: Boolean(org?.public_business_email || org?.public_business_phone),
      opportunities: opps.map((o) => ({
        opportunity_type: String(o.opportunity_type),
        evidence_class: String(o.evidence_class),
        confidence: Number(o.confidence ?? 50),
        verification_status: String(o.verification_status ?? 'unverified'),
      })),
      feedbackSignals: directFbs.map((f) => ({
        numeric_weight: Number(f.numeric_weight),
        created_at: f.created_at,
      })),
      categoryFeedbackSignals: categoryFbs.map((f) => ({
        numeric_weight: Number(f.numeric_weight),
        created_at: f.created_at,
      })),
      scoringWeights: config.scoringWeights,
      configuredCities: config.cities,
      priorityCategories: config.brandFocus.priority_categories ?? [],
      priorityOpportunityTypes: config.brandFocus.priority_opportunity_types ?? [],
      brandKeywords: config.brandFocus.keywords ?? [],
    });

    const cached = cachedByEvent.get(eventId);
    // PRD Section 1.1 & 10: Scores computed on read, cached, stored ONLY when inputs_hash changes!
    if (!cached || cached.inputs_hash !== computed.inputs_hash) {
      scoreWriteStmts.push(
        db
          .prepare(
            `INSERT INTO event_scores (
               event_id, relevance_score, sponsorship_score, quality_score, overall_score,
               confidence_score, priority_band, needs_verification, breakdown_json,
               inputs_hash, scoring_version, computed_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(event_id) DO UPDATE SET
               relevance_score = excluded.relevance_score,
               sponsorship_score = excluded.sponsorship_score,
               quality_score = excluded.quality_score,
               overall_score = excluded.overall_score,
               confidence_score = excluded.confidence_score,
               priority_band = excluded.priority_band,
               needs_verification = excluded.needs_verification,
               breakdown_json = excluded.breakdown_json,
               inputs_hash = excluded.inputs_hash,
               scoring_version = excluded.scoring_version,
               computed_at = excluded.computed_at`,
          )
          .bind(
            eventId,
            computed.relevance_score,
            computed.sponsorship_score,
            computed.quality_score,
            computed.overall_score,
            computed.confidence_score,
            computed.priority_band,
            computed.needs_verification ? 1 : 0,
            JSON.stringify(computed.breakdown),
            computed.inputs_hash,
            computed.scoring_version,
            nowIso,
          ),
      );
    }

    enriched.push({
      ...ev,
      is_conflicting: Boolean(ev.is_conflicting),
      categories,
      organizer: org ?? null,
      opportunities: opps,
      feedback_summary: {
        count: directFbs.length,
        latest_signal: directFbs[0]?.signal ?? null,
        recent: directFbs.slice(0, 5).map((f) => ({
          id: f.id,
          signal: f.signal,
          reason: f.reason,
          created_at: f.created_at,
        })),
      },
      score: computed,
    });
  }

  if (scoreWriteStmts.length > 0) {
    const scoreRes = await db.batch(scoreWriteStmts);
    for (const r of scoreRes) {
      rowsWritten += r.meta?.rows_written ?? 0;
    }
  }

  enriched.sort((a, b) => b.score.overall_score - a.score.overall_score);
  return { events: enriched, rowsRead, rowsWritten, config };
}

app.get('/api/v1/dashboard/summary', requireRole('viewer'), async (c) => {
  const db = c.env.DB;
  const { events: allEvents, rowsRead, rowsWritten, config } = await hydrateAndScoreEvents(db, { limit: 40 });
  const events = allEvents.filter((e) => e.status !== 'completed' && e.status !== 'cancelled');

  const [pipelineRes, pendingSubRes, lastCrawlRes, sourcesCountRes] = await db.batch([
    db.prepare('SELECT stage, COUNT(*) AS count FROM pipeline_items WHERE deleted_at IS NULL GROUP BY stage'),
    db.prepare("SELECT COUNT(*) AS count FROM submissions WHERE moderation_status = 'pending'"),
    db.prepare(
      "SELECT id, job_type, status, finished_at, items_processed, items_written FROM job_runs WHERE status IN ('succeeded', 'partial') ORDER BY finished_at DESC LIMIT 1",
    ),
    db.prepare(
      'SELECT permission_status, is_enabled, COUNT(*) AS count FROM source_registry GROUP BY permission_status, is_enabled',
    ),
  ]);

  const quota = await getQuotaSnapshot(db);
  const lastCrawl = (lastCrawlRes?.results?.[0] ?? null) as {
    id: string;
    job_type: string;
    status: string;
    finished_at: string | null;
    items_processed: number;
    items_written: number;
  } | null;

  let crawlStaleWarning = false;
  let hoursSinceLastCrawl: number | null = null;
  if (lastCrawl?.finished_at) {
    hoursSinceLastCrawl = Number(
      ((Date.now() - new Date(lastCrawl.finished_at).getTime()) / 3_600_000).toFixed(1),
    );
    crawlStaleWarning = hoursSinceLastCrawl > 36;
  } else {
    crawlStaleWarning = true;
  }

  await recordQuotaUsage(db, {
    d1_reads: rowsRead + 4,
    d1_writes: rowsWritten,
    workers_requests: 1,
  });

  return c.json({
    kpis: {
      total_active_events: events.length,
      p1_opportunities: events.filter((e) => e.score.priority_band === 'P1').length,
      confirmed_sponsorships: events.filter((e) =>
        e.opportunities.some((o) => o.evidence_class === 'confirmed_availability'),
      ).length,
      pending_submissions: Number((pendingSubRes?.results?.[0] as { count?: number } | undefined)?.count ?? 0),
    },
    configured_cities: config.cities,
    configured_categories: config.categories,
    top_events: events.slice(0, 10),
    pipeline_by_stage: pipelineRes?.results ?? [],
    source_counts: sourcesCountRes?.results ?? [],
    last_crawl: lastCrawl,
    crawl_watchdog: {
      stale_over_36h: crawlStaleWarning,
      hours_since_last_success: hoursSinceLastCrawl,
    },
    quota,
    request_id: c.get('requestId'),
  });
});

app.get('/api/v1/events', requireRole('viewer'), async (c) => {
  const city = c.req.query('city') || null;
  const category = c.req.query('category') || null;
  const band = c.req.query('band') || null;
  const status = c.req.query('status') || null;
  const conflictingOnly = c.req.query('conflicting') === 'true';
  const needsVerificationOnly = c.req.query('needs_verification') === 'true';
  const sort = c.req.query('sort') || 'overall_score';
  const page = Math.max(1, Number(c.req.query('page') || 1) || 1);
  const pageSize = Math.min(50, Math.max(5, Number(c.req.query('page_size') || 20) || 20));
  const q = c.req.query('q')?.trim() || null;

  const { events, rowsRead, rowsWritten } = await hydrateAndScoreEvents(c.env.DB, {
    cityFilter: city,
    limit: 100,
  });
  let filtered = events;

  if (category) {
    filtered = filtered.filter((e) => e.categories.some((cat) => cat.toLowerCase() === category.toLowerCase()));
  }
  if (band) {
    filtered = filtered.filter((e) => e.score.priority_band === band);
  }
  if (!status) {
    // Default discovery view excludes completed/cancelled past editions so stale 2026 races don't clutter upcoming slate
    filtered = filtered.filter((e) => e.status !== 'completed' && e.status !== 'cancelled');
  } else if (status !== 'all') {
    filtered = filtered.filter((e) => e.status === status);
  }
  if (conflictingOnly) {
    filtered = filtered.filter((e) => e.is_conflicting);
  }
  if (needsVerificationOnly) {
    filtered = filtered.filter((e) => e.score.needs_verification || e.is_conflicting);
  }
  if (q) {
    const safeFtsQuery = q
      .replace(/[^\w\s]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => `"${term}"*`)
      .join(' ');
    if (safeFtsQuery) {
      const ftsRes = await c.env.DB.prepare('SELECT event_id FROM events_fts WHERE events_fts MATCH ? LIMIT 80')
        .bind(safeFtsQuery)
        .all<{ event_id: string }>();
      const matchedIds = new Set((ftsRes.results ?? []).map((r) => r.event_id));
      filtered = filtered.filter((e) => matchedIds.has(String(e.id)));
    }
  }

  if (sort === 'start_at_utc') {
    filtered.sort((a, b) => (a.start_at_utc ?? '9999').localeCompare(b.start_at_utc ?? '9999'));
  } else if (sort === 'confidence_score') {
    filtered.sort((a, b) => b.score.confidence_score - a.score.confidence_score);
  } else {
    filtered.sort((a, b) => b.score.overall_score - a.score.overall_score);
  }

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const offset = (page - 1) * pageSize;
  const paged = filtered.slice(offset, offset + pageSize);

  await recordQuotaUsage(c.env.DB, {
    d1_reads: rowsRead,
    d1_writes: rowsWritten,
    workers_requests: 1,
  });

  return c.json({
    events: paged,
    total,
    page,
    page_size: pageSize,
    total_pages: totalPages,
    meta: { rows_read: rowsRead },
    request_id: c.get('requestId'),
  });
});

app.get('/api/v1/events/:id', requireRole('viewer'), async (c) => {
  const id = c.req.param('id');
  const { events, rowsRead, rowsWritten } = await hydrateAndScoreEvents(c.env.DB, { eventId: id, limit: 1 });
  const found = events[0];
  if (!found) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Event not found', request_id: c.get('requestId') } }, 404);
  }
  const [sourcesRes, clusterRes] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM event_sources WHERE event_id = ? ORDER BY fetched_at DESC').bind(id),
    c.env.DB.prepare('SELECT * FROM event_clusters WHERE id = ?').bind(found.cluster_id ?? ''),
  ]);
  await recordQuotaUsage(c.env.DB, {
    d1_reads: rowsRead + (sourcesRes?.meta?.rows_read ?? 0) + (clusterRes?.meta?.rows_read ?? 0),
    d1_writes: rowsWritten,
    workers_requests: 1,
  });
  return c.json({
    event: found,
    sources: sourcesRes?.results ?? [],
    cluster: clusterRes?.results?.[0] ?? null,
    meta: { rows_read: rowsRead, score_rows_written: rowsWritten },
    request_id: c.get('requestId'),
  });
});

app.get('/api/v1/events/:id/sources', requireRole('viewer'), async (c) => {
  const id = c.req.param('id');
  const res = await c.env.DB.prepare('SELECT * FROM event_sources WHERE event_id = ? ORDER BY fetched_at DESC')
    .bind(id)
    .all();
  return c.json({ sources: res.results ?? [], request_id: c.get('requestId') });
});

// --- PHASE 3: INTELLIGENCE (FEEDBACK, RECOMMENDATIONS, SPONSORSHIP, ORGANIZERS & DPDP) ---

app.post('/api/v1/events/:id/feedback', requireRole('planner'), async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = FeedbackRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Valid feedback signal required',
          details: parsed.error.issues,
          request_id: c.get('requestId'),
        },
      },
      422,
    );
  }

  const eventRow = await c.env.DB.prepare('SELECT id, city FROM events WHERE id = ? AND deleted_at IS NULL LIMIT 1')
    .bind(id)
    .first<{ id: string; city: string }>();
  if (!eventRow) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Event not found', request_id: c.get('requestId') } }, 404);
  }

  const primaryCat = await c.env.DB.prepare(
    'SELECT category FROM event_categories WHERE event_id = ? ORDER BY is_primary DESC LIMIT 1',
  )
    .bind(id)
    .first<{ category: string }>();

  const user = c.get('user')!;
  const feedbackId = generateId('fb');
  const numericWeight = FEEDBACK_SIGNAL_WEIGHTS[parsed.data.signal];
  const nowIso = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO event_feedback (
       id, event_id, user_id, signal, numeric_weight, reason, category_snapshot, city_snapshot, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      feedbackId,
      id,
      user.id,
      parsed.data.signal,
      numericWeight,
      parsed.data.reason?.trim() || null,
      primaryCat?.category ?? null,
      eventRow.city,
      nowIso,
    )
    .run();

  await writeAuditLog(c.env.DB, {
    actorUserId: user.id,
    action: 'event.feedback_recorded',
    targetType: 'event',
    targetId: id,
    metadata: { signal: parsed.data.signal, numeric_weight: numericWeight, category: primaryCat?.category ?? null },
    requestId: c.get('requestId'),
  });

  const { events: updatedEvents, rowsRead, rowsWritten } = await hydrateAndScoreEvents(c.env.DB, {
    eventId: id,
    limit: 1,
  });
  await recordQuotaUsage(c.env.DB, {
    d1_reads: rowsRead + 2,
    d1_writes: rowsWritten + 2,
    workers_requests: 1,
  });

  return c.json(
    {
      ok: true,
      feedback_id: feedbackId,
      event: updatedEvents[0] ?? null,
      request_id: c.get('requestId'),
    },
    201,
  );
});

app.get('/api/v1/recommendations', requireRole('viewer'), async (c) => {
  const city = c.req.query('city') || null;
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit') || 12) || 12));
  const { events: allEvents, rowsRead, rowsWritten, config } = await hydrateAndScoreEvents(c.env.DB, {
    cityFilter: city,
    limit: 100,
  });
  const events = allEvents.filter((e) => e.status !== 'completed' && e.status !== 'cancelled');

  const nowMs = Date.now();
  const ranked = events
    .map((ev) => {
      const reasons: string[] = [];
      if (ev.score.priority_band === 'P1') reasons.push('P1 high-fit score');
      else if (ev.score.priority_band === 'P2') reasons.push('P2 strong-fit score');

      if (ev.opportunities.some((o) => o.evidence_class === 'confirmed_availability' && o.verification_status !== 'rejected')) {
        reasons.push('Confirmed open sponsorship');
      } else if (
        ev.opportunities.some((o) => o.evidence_class === 'historical_sponsorship_evidence' && o.verification_status !== 'rejected')
      ) {
        reasons.push('Historical sponsor activity');
      }

      if (ev.feedback_summary.latest_signal === 'high_priority' || ev.feedback_summary.latest_signal === 'interested') {
        reasons.push('Boosted by planner feedback');
      } else if (ev.feedback_summary.latest_signal === 'not_relevant') {
        reasons.push('Marked not relevant (kept visible)');
      }

      if (ev.start_at_utc) {
        const daysOut = Math.round((new Date(ev.start_at_utc).getTime() - nowMs) / 86_400_000);
        if (daysOut >= 21 && daysOut <= 150) {
          reasons.push(`Lead window: ${daysOut}d out`);
        }
      }

      if (ev.status === 'forecast_inferred') {
        reasons.push('Forecast watch — confirm official dates');
      }

      return {
        ...ev,
        recommendation_reasons: reasons,
      };
    })
    .sort((a, b) => {
      const scoreDiff = b.score.overall_score - a.score.overall_score;
      if (Math.abs(scoreDiff) > 0.01) return scoreDiff;
      const rankA = a.status === 'confirmed' ? 1 : 0;
      const rankB = b.status === 'confirmed' ? 1 : 0;
      return rankB - rankA;
    });

  await recordQuotaUsage(c.env.DB, {
    d1_reads: rowsRead,
    d1_writes: rowsWritten,
    workers_requests: 1,
  });

  return c.json({
    recommendations: ranked.slice(0, limit),
    total: ranked.length,
    meta: { rows_read: rowsRead, scoring_version: config.scoringWeights.version },
    request_id: c.get('requestId'),
  });
});

app.get('/api/v1/sponsorship', requireRole('viewer'), async (c) => {
  const city = c.req.query('city') || null;
  const oppType = c.req.query('opportunity_type') || null;
  const evidenceClass = c.req.query('evidence_class') || null;
  const verificationStatus = c.req.query('verification_status') || null;
  const q = c.req.query('q')?.trim().toLowerCase() || null;

  const { events: allEvents, rowsRead, rowsWritten, config } = await hydrateAndScoreEvents(c.env.DB, {
    cityFilter: city,
    limit: 100,
  });
  const events = allEvents.filter((e) => e.status !== 'completed' && e.status !== 'cancelled');

  const flattened = events.flatMap((ev) =>
    ev.opportunities.map((o) => {
      const historicalSponsors = parseHistoricalSponsors(o.historical_sponsors_json);
      return {
        id: String(o.id),
        event_id: String(ev.id),
        event_title: String(ev.title),
        city: String(ev.city),
        start_at_utc: (ev.start_at_utc as string | null) ?? null,
        event_status: String(ev.status),
        categories: ev.categories,
        organizer_id: ev.organizer ? String(ev.organizer.organizer_id) : null,
        organizer_name: ev.organizer ? String(ev.organizer.name) : null,
        opportunity_type: String(o.opportunity_type),
        evidence_class: String(o.evidence_class),
        evidence_text: String(o.evidence_text),
        source_url: String(o.source_url),
        historical_sponsors: historicalSponsors,
        confidence: Number(o.confidence ?? 50),
        verification_status: String(o.verification_status ?? 'unverified'),
        verified_by: (o.verified_by as string | null) ?? null,
        overall_score: ev.score.overall_score,
        priority_band: ev.score.priority_band,
        confidence_score: ev.score.confidence_score,
      };
    }),
  );

  const summary = {
    total: flattened.length,
    confirmed_availability: flattened.filter((o) => o.evidence_class === 'confirmed_availability').length,
    potential_opportunity: flattened.filter((o) => o.evidence_class === 'potential_opportunity').length,
    historical_sponsorship_evidence: flattened.filter((o) => o.evidence_class === 'historical_sponsorship_evidence')
      .length,
    verified_count: flattened.filter((o) => o.verification_status === 'verified').length,
    unverified_count: flattened.filter((o) => o.verification_status === 'unverified').length,
    rejected_count: flattened.filter((o) => o.verification_status === 'rejected').length,
  };

  const nonRejected = [...flattened]
    .filter((o) => o.verification_status !== 'rejected')
    .sort((a, b) => b.overall_score - a.overall_score || b.confidence - a.confidence);
  const featured =
    nonRejected.find((o) => o.evidence_class === 'confirmed_availability') ?? nonRejected[0] ?? null;

  let filtered = flattened;
  if (oppType) {
    filtered = filtered.filter((o) => o.opportunity_type === oppType);
  }
  if (evidenceClass) {
    filtered = filtered.filter((o) => o.evidence_class === evidenceClass);
  }
  if (verificationStatus) {
    filtered = filtered.filter((o) => o.verification_status === verificationStatus);
  }
  if (q) {
    filtered = filtered.filter((o) => {
      const hay = [
        o.event_title,
        o.city,
        o.opportunity_type,
        o.evidence_text,
        o.organizer_name ?? '',
        ...o.historical_sponsors,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  filtered.sort((a, b) => b.overall_score - a.overall_score || b.confidence - a.confidence);

  await recordQuotaUsage(c.env.DB, {
    d1_reads: rowsRead,
    d1_writes: rowsWritten,
    workers_requests: 1,
  });

  return c.json({
    opportunities: filtered,
    summary,
    featured,
    configured_cities: config.cities,
    meta: { rows_read: rowsRead },
    request_id: c.get('requestId'),
  });
});

app.patch('/api/v1/sponsorship/:id', requireRole('planner'), async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = SponsorshipVerifyPatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid verification update payload',
          details: parsed.error.issues,
          request_id: c.get('requestId'),
        },
      },
      422,
    );
  }

  const existing = await c.env.DB.prepare(
    'SELECT id, event_id FROM sponsorship_opportunities WHERE id = ? AND deleted_at IS NULL LIMIT 1',
  )
    .bind(id)
    .first<{ id: string; event_id: string }>();
  if (!existing) {
    return c.json(
      { error: { code: 'NOT_FOUND', message: 'Sponsorship opportunity not found', request_id: c.get('requestId') } },
      404,
    );
  }

  const user = c.get('user')!;
  const verifiedBy = parsed.data.verification_status === 'unverified' ? null : user.id;
  const nowIso = new Date().toISOString();

  await c.env.DB.prepare(
    `UPDATE sponsorship_opportunities
     SET verification_status = ?,
         evidence_class = COALESCE(?, evidence_class),
         verified_by = ?,
         updated_at = ?
     WHERE id = ?`,
  )
    .bind(parsed.data.verification_status, parsed.data.evidence_class ?? null, verifiedBy, nowIso, id)
    .run();

  await writeAuditLog(c.env.DB, {
    actorUserId: user.id,
    action: 'sponsorship.verification_updated',
    targetType: 'sponsorship_opportunities',
    targetId: id,
    metadata: {
      event_id: existing.event_id,
      verification_status: parsed.data.verification_status,
      evidence_class: parsed.data.evidence_class ?? null,
    },
    requestId: c.get('requestId'),
  });

  return c.json({
    ok: true,
    id,
    event_id: existing.event_id,
    verification_status: parsed.data.verification_status,
    verified_by: verifiedBy,
    request_id: c.get('requestId'),
  });
});

app.get('/api/v1/organizers', requireRole('viewer'), async (c) => {
  const city = c.req.query('city') || null;
  const q = c.req.query('q')?.trim().toLowerCase() || null;
  const config = await loadDynamicConfig(c.env.DB);

  const batchResults = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM organizers WHERE deleted_at IS NULL ORDER BY credibility_score DESC, name ASC'),
    c.env.DB.prepare(
      `SELECT eo.organizer_id, e.id AS event_id, e.title, e.city, e.start_at_utc, e.status
       FROM event_organizers eo
       JOIN events e ON e.id = eo.event_id
       WHERE e.deleted_at IS NULL`,
    ),
    c.env.DB.prepare(
      `SELECT eo.organizer_id, so.historical_sponsors_json
       FROM event_organizers eo
       JOIN sponsorship_opportunities so ON so.event_id = eo.event_id
       WHERE so.deleted_at IS NULL`,
    ),
  ]);
  const [orgsRes, linkedRes, sponsorsRes] = batchResults;
  const rowsRead = batchResults.reduce((sum, r) => sum + (r?.meta?.rows_read ?? 0), 0);

  const eventsByOrg = new Map<
    string,
    Array<{ event_id: string; title: string; city: string; start_at_utc: string | null; status: string }>
  >();
  for (const row of (linkedRes?.results ?? []) as Array<{
    organizer_id: string;
    event_id: string;
    title: string;
    city: string;
    start_at_utc: string | null;
    status: string;
  }>) {
    const list = eventsByOrg.get(row.organizer_id) ?? [];
    list.push({
      event_id: row.event_id,
      title: row.title,
      city: row.city,
      start_at_utc: row.start_at_utc,
      status: row.status,
    });
    eventsByOrg.set(row.organizer_id, list);
  }

  const sponsorsByOrg = new Map<string, Set<string>>();
  for (const row of (sponsorsRes?.results ?? []) as Array<{
    organizer_id: string;
    historical_sponsors_json: string | null;
  }>) {
    const set = sponsorsByOrg.get(row.organizer_id) ?? new Set<string>();
    for (const sp of parseHistoricalSponsors(row.historical_sponsors_json)) {
      set.add(sp);
    }
    sponsorsByOrg.set(row.organizer_id, set);
  }

  let organizers = ((orgsRes?.results ?? []) as Array<Record<string, unknown>>).map((o) => {
    const oid = String(o.id);
    const linkedEvents = eventsByOrg.get(oid) ?? [];
    return {
      id: oid,
      name: String(o.name),
      website_url: (o.website_url as string | null) ?? null,
      public_business_email: (o.public_business_email as string | null) ?? null,
      public_business_phone: (o.public_business_phone as string | null) ?? null,
      phone_source_url: (o.phone_source_url as string | null) ?? null,
      phone_permitted_whatsapp: Number(o.phone_permitted_whatsapp ?? 0) === 1,
      city: (o.city as string | null) ?? null,
      credibility_score: o.credibility_score !== null && o.credibility_score !== undefined ? Number(o.credibility_score) : null,
      retention_expires_at: (o.retention_expires_at as string | null) ?? null,
      event_count: linkedEvents.length,
      linked_events: linkedEvents,
      historical_sponsors: Array.from(sponsorsByOrg.get(oid) ?? []),
    };
  });

  if (city) {
    organizers = organizers.filter((o) => (o.city ?? '').toLowerCase() === city.toLowerCase());
  }
  if (q) {
    organizers = organizers.filter((o) => {
      const hay = [o.name, o.city ?? '', ...o.historical_sponsors, ...o.linked_events.map((e) => e.title)]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  await recordQuotaUsage(c.env.DB, {
    d1_reads: rowsRead,
    d1_writes: 0,
    workers_requests: 1,
  });

  return c.json({
    organizers,
    total: organizers.length,
    configured_cities: config.cities,
    meta: { rows_read: rowsRead },
    request_id: c.get('requestId'),
  });
});

app.delete('/api/v1/organizers/:id/personal-data', requireRole('admin'), async (c) => {
  const id = c.req.param('id');
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = DpdpRedactionSchema.safeParse(rawBody && typeof rawBody === 'object' ? rawBody : {});
  const reason = parsed.success ? parsed.data.reason : 'DPDP Act 2023 personal-data redaction request';

  const existing = await c.env.DB.prepare('SELECT id, name FROM organizers WHERE id = ? AND deleted_at IS NULL LIMIT 1')
    .bind(id)
    .first<{ id: string; name: string }>();
  if (!existing) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Organizer not found', request_id: c.get('requestId') } }, 404);
  }

  const redactedFields = [
    'public_business_email',
    'public_business_phone',
    'phone_source_url',
    'phone_permitted_whatsapp',
  ];
  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE organizers
     SET public_business_email = NULL,
         public_business_phone = NULL,
         phone_source_url = NULL,
         phone_permitted_whatsapp = 0,
         updated_at = ?
     WHERE id = ?`,
  )
    .bind(nowIso, id)
    .run();

  // Never log the deleted PII values inside audit metadata
  await writeAuditLog(c.env.DB, {
    actorUserId: c.get('user')!.id,
    action: 'organizer.dpdp_personal_data_redacted',
    targetType: 'organizers',
    targetId: id,
    metadata: { reason, redacted_fields: redactedFields },
    requestId: c.get('requestId'),
  });

  return c.json({
    ok: true,
    organizer_id: id,
    redacted_fields: redactedFields,
    request_id: c.get('requestId'),
  });
});

app.get('/api/v1/discovery/history', requireRole('viewer'), async (c) => {
  const [jobRes, discRes] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM job_runs ORDER BY started_at DESC LIMIT 25'),
    c.env.DB.prepare('SELECT * FROM discovery_runs ORDER BY started_at DESC LIMIT 25'),
  ]);
  return c.json({
    runs: jobRes?.results ?? [],
    discovery_runs: discRes?.results ?? [],
    request_id: c.get('requestId'),
  });
});

app.post('/api/v1/admin/discovery/run', requireRole('admin'), async (c) => {
  const snapshot = await getQuotaSnapshot(c.env.DB);
  const gate = evaluateCrawlerWriteGate(snapshot);
  if (!gate.allowed) {
    return c.json({ error: { code: gate.code, message: gate.message, request_id: c.get('requestId') } }, 429);
  }

  const nowIso = new Date().toISOString();
  const user = c.get('user')!;
  let dispatchMode = 'local_cli_ready';

  if (
    c.env.GITHUB_DISPATCH_ENABLED === 'true' &&
    c.env.GITHUB_DISPATCH_TOKEN &&
    c.env.GITHUB_REPO_SLUG
  ) {
    const ghRes = await fetch(
      `https://api.github.com/repos/${c.env.GITHUB_REPO_SLUG}/actions/workflows/crawl.yml/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${c.env.GITHUB_DISPATCH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'AirbornEventIntelligence/1.1',
        },
        body: JSON.stringify({ ref: 'main', inputs: { run_type: 'manual' } }),
      },
    );
    if (!ghRes.ok) {
      return c.json(
        {
          error: {
            code: 'GITHUB_DISPATCH_FAILED',
            message: `GitHub workflow dispatch returned HTTP ${ghRes.status}`,
            request_id: c.get('requestId'),
          },
        },
        502,
      );
    }
    dispatchMode = 'github_actions_dispatched';
  }

  const runId = generateId('job');
  await c.env.DB.prepare(
    `INSERT INTO job_runs (
       id, job_type, trigger_source, status, items_processed, items_written,
       response_summary_json, started_at, finished_at
     ) VALUES (?, 'manual_dispatch', ?, 'succeeded', 0, 0, ?, ?, ?)`,
  )
    .bind(runId, user.email, JSON.stringify({ mode: dispatchMode }), nowIso, nowIso)
    .run();

  await writeAuditLog(c.env.DB, {
    actorUserId: user.id,
    action: 'discovery.manual_run_triggered',
    targetType: 'job_runs',
    targetId: runId,
    metadata: { mode: dispatchMode },
    requestId: c.get('requestId'),
  });

  return c.json({
    ok: true,
    job_run_id: runId,
    mode: dispatchMode,
    message:
      dispatchMode === 'github_actions_dispatched'
        ? 'GitHub Actions crawl.yml workflow dispatched.'
        : 'Recorded manual crawl trigger (local mode: run `uv run python -m airborn_crawler.pipeline` to ingest batch).',
    request_id: c.get('requestId'),
  });
});

const MONTH_LOOKUP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function parseExplicitScrapedDateToUtc(raw: string): { utcIso: string; explicitTime: boolean } | null {
  const cleaned = raw.trim().replace(/(\d{1,2})\s*(st|nd|rd|th)\b/gi, '$1');
  if (
    /\b(?:tbc|tba|tbd|to\s+be\s+announced|date\s+not\s+announced|coming\s+soon|tentative|last\s+checked|last\s+edition|copyright)\b|©/i.test(
      cleaned,
    )
  ) {
    return null;
  }

  // 1. ISO-8601 YYYY-MM-DD...
  if (/^\d{4}-\d{2}-\d{2}/.test(cleaned)) {
    const hasTime = cleaned.length > 10 && /[T:]/i.test(cleaned);
    const isoInput = hasTime
      ? /[Z+\-]\d{0,2}:?\d{0,2}$/i.test(cleaned)
        ? cleaned
        : `${cleaned}+05:30`
      : `${cleaned.slice(0, 10)}T06:00:00+05:30`;
    const dt = new Date(isoInput);
    if (!Number.isNaN(dt.getTime())) {
      return { utcIso: dt.toISOString(), explicitTime: hasTime };
    }
  }

  // 2. DD Month YYYY (e.g. "17 January 2027")
  const dmyText = cleaned.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})[,\s]+(20[2-3]\d)\b/);
  if (dmyText) {
    const day = Number(dmyText[1]);
    const month = MONTH_LOOKUP[dmyText[2]!.toLowerCase()];
    const year = Number(dmyText[3]);
    if (month && day >= 1 && day <= 31) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T06:00:00+05:30`;
      const dt = new Date(iso);
      if (!Number.isNaN(dt.getTime())) return { utcIso: dt.toISOString(), explicitTime: false };
    }
  }

  // 3. Month DD, YYYY (e.g. "January 17, 2027")
  const mdyText = cleaned.match(/\b([A-Za-z]{3,9})\s+(\d{1,2})[,\s]+(20[2-3]\d)\b/);
  if (mdyText) {
    const month = MONTH_LOOKUP[mdyText[1]!.toLowerCase()];
    const day = Number(mdyText[2]);
    const year = Number(mdyText[3]);
    if (month && day >= 1 && day <= 31) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T06:00:00+05:30`;
      const dt = new Date(iso);
      if (!Number.isNaN(dt.getTime())) return { utcIso: dt.toISOString(), explicitTime: false };
    }
  }

  // 4. India DD/MM/YYYY with mandatory 4-digit year
  const dmySlash = cleaned.match(/\b(\d{1,2})[/\-.](\d{1,2})[/\-.](20[2-3]\d)\b/);
  if (dmySlash) {
    const day = Number(dmySlash[1]);
    const month = Number(dmySlash[2]);
    const year = Number(dmySlash[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T06:00:00+05:30`;
      const dt = new Date(iso);
      if (!Number.isNaN(dt.getTime())) return { utcIso: dt.toISOString(), explicitTime: false };
    }
  }

  return null;
}

function toIstCalendarDateString(utcIso: string): string {
  const shiftedMs = new Date(utcIso).getTime() + 5.5 * 3_600_000;
  return new Date(shiftedMs).toISOString().slice(0, 10);
}

function isPastIstEventDate(startUtc: string | null | undefined, endUtc?: string | null, now = new Date()): boolean {
  const refIso = endUtc || startUtc;
  if (!refIso) return false;
  const evDay = toIstCalendarDateString(refIso);
  const todayIst = toIstCalendarDateString(now.toISOString());
  return evDay < todayIst;
}

async function scrapeOfficialEventMetadata(targetUrl: string): Promise<{
  startAtUtc: string | null;
  endAtUtc: string | null;
  startTimeExplicit: boolean;
  provenance: string;
}> {
  try {
    const parsedUrl = new URL(targetUrl);
    const host = parsedUrl.hostname.toLowerCase();
    if (/\.(?:example)\.(?:org|com|net)$/i.test(host)) {
      return { startAtUtc: null, endAtUtc: null, startTimeExplicit: false, provenance: 'offline_fixture_domain' };
    }
    if (
      host.endsWith('bookmyshow.com') ||
      host.endsWith('allevents.in') ||
      host.endsWith('townscript.com') ||
      host.endsWith('district.in')
    ) {
      return { startAtUtc: null, endAtUtc: null, startTimeExplicit: false, provenance: 'blocked_restricted_platform' };
    }

    // Polite robots.txt check before fetching page
    try {
      const robotsRes = await fetch(`${parsedUrl.origin}/robots.txt`, {
        headers: { 'User-Agent': 'AirbornEventBot/1.1' },
        signal: AbortSignal.timeout(3000),
      });
      if (robotsRes.ok) {
        const robotsTxt = await robotsRes.text();
        if (/User-agent:\s*\*[\s\S]*?Disallow:\s*\/\s*$/m.test(robotsTxt) && !/Allow:\s*\//i.test(robotsTxt)) {
          return { startAtUtc: null, endAtUtc: null, startTimeExplicit: false, provenance: 'blocked_by_robots' };
        }
      }
    } catch {
      // Proceed if robots.txt is unreachable
    }

    const res = await fetch(targetUrl, {
      headers: { 'User-Agent': 'AirbornEventBot/1.1' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      return { startAtUtc: null, endAtUtc: null, startTimeExplicit: false, provenance: `http_${res.status}` };
    }
    const html = (await res.text()).slice(0, 250_000);
    if (/cf-turnstile|g-recaptcha|h-captcha|verify you are human/i.test(html)) {
      return { startAtUtc: null, endAtUtc: null, startTimeExplicit: false, provenance: 'challenge_stopped' };
    }

    // Priority 1: JSON-LD SportsEvent / Event startDate
    const ldMatches = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const m of ldMatches) {
      const rawJson = m[1]?.trim();
      if (!rawJson) continue;
      const sdMatch = rawJson.match(/"@type"\s*:\s*"(?:SportsEvent|Event)"[\s\S]{0,1500}?"startDate"\s*:\s*"([^"]+)"/i);
      if (sdMatch?.[1]) {
        const parsed = parseExplicitScrapedDateToUtc(sdMatch[1]);
        if (parsed) {
          return {
            startAtUtc: parsed.utcIso,
            endAtUtc: null,
            startTimeExplicit: parsed.explicitTime,
            provenance: 'json_ld.startDate',
          };
        }
      }
    }

    // Priority 2: <time datetime="...">
    const timeMatch = html.match(/<time[^>]*datetime=["']([^"']+)["']/i);
    if (timeMatch?.[1]) {
      const parsed = parseExplicitScrapedDateToUtc(timeMatch[1]);
      if (parsed) {
        return {
          startAtUtc: parsed.utcIso,
          endAtUtc: null,
          startTimeExplicit: parsed.explicitTime,
          provenance: 'html.time.datetime',
        };
      }
    }

    // Priority 3: Visible text excluding <script>, <style>, <footer>
    const visibleText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 4000);

    if (!/\b(?:tbc|date\s+not\s+announced|date\s+to\s+be\s+announced)\b/i.test(visibleText.slice(0, 500))) {
      // Multi-day range first (e.g. "22–24 January 2027")
      const rangeRegex =
        /\b(\d{1,2})\s*(?:st|nd|rd|th)?\s*[–—\-]\s*(\d{1,2})\s*(?:st|nd|rd|th)?\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[,\s]+(20[2-3]\d)\b/i;
      const rm = visibleText.match(rangeRegex);
      if (rm) {
        const pStart = parseExplicitScrapedDateToUtc(`${rm[1]} ${rm[3]} ${rm[4]}`);
        const pEnd = parseExplicitScrapedDateToUtc(`${rm[2]} ${rm[3]} ${rm[4]}`);
        if (pStart) {
          return {
            startAtUtc: pStart.utcIso,
            endAtUtc: pEnd?.utcIso ?? null,
            startTimeExplicit: false,
            provenance: 'html.visible_date_range',
          };
        }
      }

      const fullDateRegex =
        /\b(?:\d{1,2}\s*(?:st|nd|rd|th)?\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[,\s]+20[2-3]\d|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}\s*(?:st|nd|rd|th)?[,\s]+20[2-3]\d|\d{1,2}[/\-.]\d{1,2}[/\-.]20[2-3]\d)\b/gi;
      for (const dm of visibleText.matchAll(fullDateRegex)) {
        const idx = dm.index ?? 0;
        const prefix = visibleText.slice(Math.max(0, idx - 35), idx);
        if (/(?:checked|updated|published|last\s+edition|previous\s+edition|copyright|©)\s*[:\-]?\s*$/i.test(prefix)) {
          continue;
        }
        const parsed = parseExplicitScrapedDateToUtc(dm[0]);
        if (parsed) {
          return {
            startAtUtc: parsed.utcIso,
            endAtUtc: null,
            startTimeExplicit: parsed.explicitTime,
            provenance: 'html.visible_date',
          };
        }
      }
    }

    return { startAtUtc: null, endAtUtc: null, startTimeExplicit: false, provenance: 'not_published_on_source' };
  } catch {
    return { startAtUtc: null, endAtUtc: null, startTimeExplicit: false, provenance: 'fetch_unreachable' };
  }
}

async function verifyEventRecordFromInternet(db: D1Database, eventId: string) {
  const row = await db
    .prepare(
      `SELECT id, title, start_at_utc, end_at_utc, status, verification_status, is_conflicting, primary_url, registration_url
       FROM events
       WHERE id = ? AND deleted_at IS NULL
       LIMIT 1`,
    )
    .bind(eventId)
    .first<{
      id: string;
      title: string;
      start_at_utc: string | null;
      end_at_utc: string | null;
      status: string;
      verification_status: string;
      is_conflicting: number;
      primary_url: string;
      registration_url: string | null;
    }>();
  if (!row) return null;

  const targetUrl = row.primary_url || row.registration_url || '';
  const scraped = targetUrl
    ? await scrapeOfficialEventMetadata(targetUrl)
    : { startAtUtc: null, endAtUtc: null, startTimeExplicit: false, provenance: 'no_url' };
  const nowIso = new Date().toISOString();

  let nextStart = row.start_at_utc;
  let nextEnd = row.end_at_utc;
  let nextVerification = row.verification_status;
  let verifyOutcome = scraped.provenance;

  if (scraped.startAtUtc) {
    if (!nextStart) {
      nextStart = scraped.startAtUtc;
      nextEnd = scraped.endAtUtc ?? nextEnd;
      nextVerification = 'verified';
      verifyOutcome = `date_discovered_on_official:${scraped.provenance}`;
    } else if (toIstCalendarDateString(nextStart) === toIstCalendarDateString(scraped.startAtUtc)) {
      if (!nextEnd && scraped.endAtUtc) nextEnd = scraped.endAtUtc;
      if (!row.is_conflicting) nextVerification = 'verified';
      verifyOutcome = `verified_match:${scraped.provenance}`;
    } else if (isPastIstEventDate(nextStart, nextEnd) && !isPastIstEventDate(scraped.startAtUtc, scraped.endAtUtc)) {
      // Official site now announces a newer upcoming edition
      nextStart = scraped.startAtUtc;
      nextEnd = scraped.endAtUtc;
      nextVerification = 'verified';
      verifyOutcome = `upgraded_to_next_edition:${scraped.provenance}`;
    } else {
      nextVerification = 'needs_verification';
      verifyOutcome = `date_mismatch_with_official:${toIstCalendarDateString(scraped.startAtUtc)}`;
    }
  }

  const past = isPastIstEventDate(nextStart, nextEnd);
  const nextStatus =
    row.status === 'forecast_inferred' || row.status === 'cancelled'
      ? row.status
      : past
        ? 'completed'
        : 'confirmed';

  await db
    .prepare(
      `UPDATE events
       SET start_at_utc = ?,
           end_at_utc = ?,
           status = ?,
           verification_status = ?,
           last_verified_at = ?,
           updated_at = ?
       WHERE id = ?`,
    )
    .bind(nextStart, nextEnd, nextStatus, nextVerification, nowIso, nowIso, row.id)
    .run();

  const srcRow = await db
    .prepare('SELECT id, field_provenance_json FROM event_sources WHERE event_id = ? ORDER BY fetched_at DESC LIMIT 1')
    .bind(row.id)
    .first<{ id: string; field_provenance_json: string }>();
  if (srcRow) {
    let prov: Record<string, string> = {};
    try {
      prov = JSON.parse(srcRow.field_provenance_json || '{}') as Record<string, string>;
    } catch {
      prov = {};
    }
    prov.internet_verified_at = nowIso;
    prov.internet_verification = verifyOutcome;
    if (scraped.startAtUtc) {
      prov.start_time_explicit = scraped.startTimeExplicit ? 'true' : 'false';
    }
    await db
      .prepare('UPDATE event_sources SET field_provenance_json = ?, fetched_at = ? WHERE id = ?')
      .bind(JSON.stringify(prov), nowIso, srcRow.id)
      .run();
  }

  return {
    event_id: row.id,
    status: nextStatus,
    verification_status: nextVerification,
    start_at_utc: nextStart,
    end_at_utc: nextEnd,
    outcome: verifyOutcome,
  };
}

app.post('/api/v1/events/:id/verify-internet', requireRole('planner'), async (c) => {
  const id = c.req.param('id');
  const result = await verifyEventRecordFromInternet(c.env.DB, id);
  if (!result) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Event not found', request_id: c.get('requestId') } }, 404);
  }

  await writeAuditLog(c.env.DB, {
    actorUserId: c.get('user')!.id,
    action: 'event.internet_verified',
    targetType: 'event',
    targetId: id,
    metadata: result,
    requestId: c.get('requestId'),
  });

  const { events } = await hydrateAndScoreEvents(c.env.DB, { eventId: id, limit: 1 });
  const [sourcesRes, clusterRes] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM event_sources WHERE event_id = ? ORDER BY fetched_at DESC').bind(id),
    c.env.DB.prepare('SELECT * FROM event_clusters WHERE id = ?').bind(events[0]?.cluster_id ?? ''),
  ]);

  return c.json({
    ok: true,
    verification: result,
    event: events[0] ?? null,
    sources: sourcesRes?.results ?? [],
    cluster: clusterRes?.results?.[0] ?? null,
    request_id: c.get('requestId'),
  });
});

app.post('/api/v1/admin/verify-all-internet', requireRole('planner'), async (c) => {
  const candidates = await c.env.DB.prepare(
    `SELECT id FROM events WHERE deleted_at IS NULL ORDER BY updated_at ASC LIMIT 15`,
  ).all<{ id: string }>();

  let checked = 0;
  let verifiedUpcoming = 0;
  let markedCompleted = 0;
  const details: Array<Record<string, unknown>> = [];

  for (const row of candidates.results ?? []) {
    const res = await verifyEventRecordFromInternet(c.env.DB, row.id);
    if (!res) continue;
    checked++;
    if (res.status === 'completed') markedCompleted++;
    else if (res.verification_status === 'verified') verifiedUpcoming++;
    details.push(res);
  }

  await writeAuditLog(c.env.DB, {
    actorUserId: c.get('user')!.id,
    action: 'discovery.bulk_internet_verified',
    targetType: 'events',
    metadata: { checked, verified_upcoming: verifiedUpcoming, marked_completed: markedCompleted },
    requestId: c.get('requestId'),
  });

  return c.json({
    ok: true,
    summary: {
      checked,
      verified_upcoming: verifiedUpcoming,
      marked_completed: markedCompleted,
    },
    details,
    request_id: c.get('requestId'),
  });
});

app.post('/api/v1/admin/discovery/paste-url', requireRole('planner'), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = ManualUrlDiscoverySchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Valid public HTTPS event URL required',
          details: parsed.error.issues,
          request_id: c.get('requestId'),
        },
      },
      422,
    );
  }

  const user = c.get('user')!;
  const nowIso = new Date().toISOString();
  const eventId = generateId('evt');
  const clusterId = generateId('clu');
  const stem = parsed.data.title_hint
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const externalKey = `manual-${parsed.data.city.toLowerCase()}-${eventId.slice(4, 14)}`;

  // Scrape official URL directly for published start date — NEVER assume or fabricate a date
  const scraped = await scrapeOfficialEventMetadata(parsed.data.url);
  const provenancePayload: Record<string, string> = {
    manual_paste_by: user.email,
    start_at_utc: scraped.provenance,
  };
  if (scraped.startAtUtc) {
    provenancePayload.start_time_explicit = scraped.startTimeExplicit ? 'true' : 'false';
  }

  const pastedStatus = isPastIstEventDate(scraped.startAtUtc, scraped.endAtUtc) ? 'completed' : 'confirmed';

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO event_clusters (id, canonical_event_id, match_confidence, duplicate_count, conflict_fields_json, created_at, updated_at)
       VALUES (?, ?, 100, 1, '{}', ?, ?)`,
    ).bind(clusterId, eventId, nowIso, nowIso),
    c.env.DB.prepare(
      `INSERT INTO events (
         id, external_key, cluster_id, title, normalized_stem, description_extract,
         city, start_at_utc, end_at_utc, status, is_conflicting, primary_url, completeness_ratio, source_count,
         verification_status, last_verified_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, 'needs_verification', ?, ?, ?)`,
    ).bind(
      eventId,
      externalKey,
      clusterId,
      parsed.data.title_hint,
      stem || parsed.data.title_hint.toLowerCase(),
      parsed.data.notes || 'Indexed from pasted official URL; date populated strictly if published on source page.',
      parsed.data.city,
      scraped.startAtUtc,
      scraped.endAtUtc,
      pastedStatus,
      parsed.data.url,
      scraped.startAtUtc ? 0.63 : 0.5,
      nowIso,
      nowIso,
      nowIso,
    ),
    c.env.DB.prepare(
      `INSERT INTO event_categories (event_id, category, is_primary, source_attribution, confidence)
       VALUES (?, ?, 1, ?, 90)`,
    ).bind(eventId, parsed.data.category, parsed.data.url),
    c.env.DB.prepare(
      `INSERT INTO event_sources (
         id, event_id, source_registry_id, source_url, retrieval_method, content_hash,
         field_provenance_json, diff_history_json, fetched_at, created_at
       ) VALUES (?, ?, 'src_inbound_submissions', ?, 'html', ?, ?, '[]', ?, ?)`,
    ).bind(
      generateId('esrc'),
      eventId,
      parsed.data.url,
      `manual_${eventId}`,
      JSON.stringify(provenancePayload),
      nowIso,
      nowIso,
    ),
    c.env.DB.prepare(
      `INSERT INTO events_fts (event_id, title, description_extract, city, venue_name, categories_text, organizer_names)
       VALUES (?, ?, ?, ?, '', ?, '')`,
    ).bind(eventId, parsed.data.title_hint, parsed.data.notes ?? '', parsed.data.city, parsed.data.category),
  ]);

  await writeAuditLog(c.env.DB, {
    actorUserId: user.id,
    action: 'discovery.manual_url_added',
    targetType: 'event',
    targetId: eventId,
    metadata: { url: parsed.data.url, city: parsed.data.city },
    requestId: c.get('requestId'),
  });

  return c.json(
    {
      ok: true,
      event_id: eventId,
      start_at_utc: scraped.startAtUtc,
      date_provenance: scraped.provenance,
      request_id: c.get('requestId'),
    },
    201,
  );
});

// --- ADMIN & SOURCE GOVERNANCE ROUTES ---

app.get('/api/v1/admin/quota', requireRole('viewer'), async (c) => {
  const snapshot = await getQuotaSnapshot(c.env.DB);
  return c.json({ quota: snapshot, request_id: c.get('requestId') });
});

app.get('/api/v1/admin/sources', requireRole('viewer'), async (c) => {
  const res = await c.env.DB.prepare(
    'SELECT * FROM source_registry ORDER BY is_enabled DESC, priority_tier ASC, name ASC',
  ).all();
  return c.json({ sources: res.results ?? [], request_id: c.get('requestId') });
});

app.post('/api/v1/admin/sources', requireRole('admin'), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = CreateSourceRegistrySchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid source payload',
          details: parsed.error.issues,
          request_id: c.get('requestId'),
        },
      },
      422,
    );
  }

  const d = parsed.data;
  if (d.is_enabled && d.permission_status !== 'approved') {
    return c.json(
      {
        error: {
          code: 'GOVERNANCE_GATE_BLOCKED',
          message: `Source cannot be enabled with permission_status '${d.permission_status}'.`,
          request_id: c.get('requestId'),
        },
      },
      400,
    );
  }

  const existingId = await c.env.DB.prepare('SELECT id FROM source_registry WHERE id = ? LIMIT 1')
    .bind(d.id)
    .first<{ id: string }>();
  if (existingId) {
    return c.json(
      {
        error: {
          code: 'SOURCE_EXISTS',
          message: `A source with ID '${d.id}' is already registered.`,
          request_id: c.get('requestId'),
        },
      },
      409,
    );
  }

  const nowIso = new Date().toISOString();
  const user = c.get('user')!;
  await c.env.DB.prepare(
    `INSERT INTO source_registry (
       id, name, url_pattern, base_url, cities_json, discovery_method,
       tos_audit_result, robots_audit_result, permission_status, is_enabled,
       priority_tier, crawl_interval_hours, rate_limit_seconds, owner_user_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      d.id,
      d.name,
      d.url_pattern,
      d.base_url,
      JSON.stringify(d.cities),
      d.discovery_method,
      d.tos_audit_result,
      d.robots_audit_result,
      d.permission_status,
      d.is_enabled ? 1 : 0,
      d.priority_tier,
      d.crawl_interval_hours,
      d.rate_limit_seconds,
      user.id,
      nowIso,
      nowIso,
    )
    .run();

  await writeAuditLog(c.env.DB, {
    actorUserId: user.id,
    action: 'source_registry.created',
    targetType: 'source_registry',
    targetId: d.id,
    metadata: { permission_status: d.permission_status, is_enabled: d.is_enabled },
    requestId: c.get('requestId'),
  });

  return c.json({ ok: true, id: d.id, request_id: c.get('requestId') }, 201);
});

app.patch('/api/v1/admin/sources/:id', requireRole('admin'), async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = SourceRegistryPatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: { code: 'VALIDATION_ERROR', message: 'Invalid source patch', details: parsed.error.issues } },
      400,
    );
  }

  const existing = await c.env.DB.prepare('SELECT * FROM source_registry WHERE id = ? LIMIT 1')
    .bind(id)
    .first<{ permission_status: string; is_enabled: number }>();
  if (!existing) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Source not found' } }, 404);
  }

  const nextStatus = parsed.data.permission_status ?? existing.permission_status;
  const requestedEnabled = parsed.data.is_enabled ?? Boolean(existing.is_enabled);
  if (requestedEnabled && nextStatus !== 'approved') {
    return c.json(
      {
        error: {
          code: 'GOVERNANCE_GATE_BLOCKED',
          message: `Cannot enable source while permission_status is '${nextStatus}'. Complete ToS/robots audit and mark 'approved' first.`,
          request_id: c.get('requestId'),
        },
      },
      400,
    );
  }

  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE source_registry
     SET permission_status = COALESCE(?, permission_status),
         is_enabled = ?,
         priority_tier = COALESCE(?, priority_tier),
         crawl_interval_hours = COALESCE(?, crawl_interval_hours),
         tos_audit_result = COALESCE(?, tos_audit_result),
         robots_audit_result = COALESCE(?, robots_audit_result),
         updated_at = ?
     WHERE id = ?`,
  )
    .bind(
      parsed.data.permission_status ?? null,
      requestedEnabled ? 1 : 0,
      parsed.data.priority_tier ?? null,
      parsed.data.crawl_interval_hours ?? null,
      parsed.data.tos_audit_result ?? null,
      parsed.data.robots_audit_result ?? null,
      nowIso,
      id,
    )
    .run();

  await writeAuditLog(c.env.DB, {
    actorUserId: c.get('user')!.id,
    action: 'source_registry.updated',
    targetType: 'source_registry',
    targetId: id,
    metadata: parsed.data,
    requestId: c.get('requestId'),
  });

  return c.json({ ok: true, request_id: c.get('requestId') });
});

app.get('/api/v1/admin/users', requireRole('admin'), async (c) => {
  const res = await c.env.DB.prepare(
    'SELECT id, email, name, role, is_allowlisted, oauth_provider, last_login_at, created_at FROM users WHERE deleted_at IS NULL ORDER BY created_at ASC',
  ).all();
  return c.json({ users: res.results ?? [], request_id: c.get('requestId') });
});

app.post('/api/v1/admin/users', requireRole('admin'), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = CreateAllowlistUserSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid user payload' } }, 400);
  }
  const nowIso = new Date().toISOString();
  const id = generateId('usr');
  await c.env.DB.prepare(
    `INSERT INTO users (id, email, name, role, is_allowlisted, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(email) DO UPDATE SET
       name = excluded.name,
       role = excluded.role,
       is_allowlisted = 1,
       deleted_at = NULL,
       updated_at = excluded.updated_at`,
  )
    .bind(id, parsed.data.email.toLowerCase(), parsed.data.name, parsed.data.role, nowIso, nowIso)
    .run();

  await writeAuditLog(c.env.DB, {
    actorUserId: c.get('user')!.id,
    action: 'user.allowlisted',
    targetType: 'user',
    targetId: parsed.data.email.toLowerCase(),
    metadata: { role: parsed.data.role },
    requestId: c.get('requestId'),
  });

  return c.json({ ok: true, request_id: c.get('requestId') }, 201);
});

app.patch('/api/v1/admin/users/:id', requireRole('admin'), async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = UserRolePatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid user patch' } }, 400);
  }
  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE users
     SET role = COALESCE(?, role),
         is_allowlisted = COALESCE(?, is_allowlisted),
         updated_at = ?
     WHERE id = ?`,
  )
    .bind(
      parsed.data.role ?? null,
      parsed.data.is_allowlisted !== undefined ? (parsed.data.is_allowlisted ? 1 : 0) : null,
      nowIso,
      id,
    )
    .run();

  await writeAuditLog(c.env.DB, {
    actorUserId: c.get('user')!.id,
    action: 'user.role_or_access_changed',
    targetType: 'user',
    targetId: id,
    metadata: parsed.data,
    requestId: c.get('requestId'),
  });

  return c.json({ ok: true, request_id: c.get('requestId') });
});

app.get('/api/v1/admin/audit-logs', requireRole('admin'), async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT a.*, u.email AS actor_email
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     ORDER BY a.created_at DESC
     LIMIT 50`,
  ).all();
  return c.json({ logs: res.results ?? [], request_id: c.get('requestId') });
});

// Phase 4: Pipeline Kanban, Outreach, Pitch Drafts, Public /submit, Telegram, .ics & Forecasts
registerPhase4Routes(app);

// Phase 5: Tiered Cited Research Assistant (Tier 1 FTS5 + Optional Vectorize & Workers AI)
registerPhase5Routes(app, { hydrateAndScoreEvents, loadDynamicConfig });

// Static Assets Fallback for Production Workers Deployment
app.all('*', async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.json(
    {
      error: {
        code: 'NOT_FOUND',
        message: 'API route not found',
        request_id: c.get('requestId'),
      },
    },
    404,
  );
});

/**
 * Single 6-hour Worker Dispatcher Cron (PRD Section 18 — 1 of 5 free crons, <2 ms CPU):
 * 1. Auto-sweeps past-dated confirmed events (before today's IST date) to status='completed'.
 * 2. Auto-enforces DPDP Act 2023 organizer retention expiry (redacts expired contacts, PII-free audit log).
 * 3. Auto-prunes expired/revoked sessions and >90-day read notifications to keep free D1 storage lean.
 * 4. Checks last crawl job age; if >36 hours old, raises an admin watchdog notification and optionally
 *    self-heals by dispatching GitHub Actions crawl.yml when quota reserve permits.
 */
export interface WatchdogSummary {
  stale: boolean;
  hours_old: number | null;
  past_events_completed: number;
  dpdp_organizers_redacted: number;
  expired_sessions_pruned: number;
  overdue_pipeline_reminded: number;
  auto_dispatched_github: boolean;
}

export async function runDispatcherWatchdog(env: Env, now = new Date()): Promise<WatchdogSummary> {
  const nowIso = now.toISOString();
  // Today's midnight in IST (UTC+05:30) converted to UTC ISO for direct lexical comparison
  const todayIstDate = toIstCalendarDateString(nowIso);
  const todayIstMidnightUtcIso = new Date(`${todayIstDate}T00:00:00+05:30`).toISOString();
  const ninetyDaysAgoIso = new Date(now.getTime() - 90 * 24 * 3_600_000).toISOString();

  // 1. Auto-archive confirmed events whose end/start date has passed in IST
  const completedSweep = await env.DB.prepare(
    `UPDATE events
     SET status = 'completed',
         updated_at = ?
     WHERE deleted_at IS NULL
       AND status = 'confirmed'
       AND COALESCE(end_at_utc, start_at_utc) IS NOT NULL
       AND COALESCE(end_at_utc, start_at_utc) < ?`,
  )
    .bind(nowIso, todayIstMidnightUtcIso)
    .run();
  const pastEventsCompleted = Number(completedSweep.meta?.changes ?? 0);

  // 2. DPDP Act 2023 automated retention expiry sweep on business organizer contacts
  const expiredOrganizers = await env.DB.prepare(
    `SELECT id
     FROM organizers
     WHERE deleted_at IS NULL
       AND retention_expires_at IS NOT NULL
       AND retention_expires_at <= ?
       AND (public_business_email IS NOT NULL OR public_business_phone IS NOT NULL)
     LIMIT 50`,
  )
    .bind(nowIso)
    .all<{ id: string }>();

  let dpdpOrganizersRedacted = 0;
  const expiredOrgIds = (expiredOrganizers.results ?? []).map((r) => r.id);
  if (expiredOrgIds.length > 0) {
    const dpdpStmts: D1PreparedStatement[] = [];
    for (const orgId of expiredOrgIds) {
      dpdpStmts.push(
        env.DB.prepare(
          `UPDATE organizers
           SET public_business_email = NULL,
               public_business_phone = NULL,
               phone_source_url = NULL,
               phone_permitted_whatsapp = 0,
               retention_expires_at = NULL,
               updated_at = ?
           WHERE id = ?`,
        ).bind(nowIso, orgId),
      );
      dpdpStmts.push(
        env.DB.prepare(
          `INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, metadata_json, created_at)
           VALUES (?, NULL, 'organizer.dpdp_retention_auto_redacted', 'organizer', ?, ?, ?)`,
        ).bind(
          generateId('aud'),
          orgId,
          JSON.stringify({ reason: 'retention_expires_at_reached', redacted_fields: ['email', 'phone'] }),
          nowIso,
        ),
      );
    }
    await env.DB.batch(dpdpStmts);
    dpdpOrganizersRedacted = expiredOrgIds.length;
  }

  // 3. Prune expired/revoked sessions & >90d read notifications to protect 5 GB D1 free storage
  const [sessionSweep] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?)`).bind(
      nowIso,
      nowIso,
    ),
    env.DB.prepare(`DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at <= ?`).bind(ninetyDaysAgoIso),
  ]);
  const expiredSessionsPruned = Number(sessionSweep?.meta?.changes ?? 0);

  // 3b. Flag overdue pipeline next-actions once (reminded_at prevents duplicate spam)
  const overduePipelines = await env.DB.prepare(
    `SELECT p.id, p.owner_user_id, p.next_action, p.next_action_due_utc, e.title AS event_title
     FROM pipeline_items p
     JOIN events e ON e.id = p.event_id
     WHERE p.deleted_at IS NULL
       AND p.stage NOT IN ('won', 'lost', 'not_now')
       AND p.next_action_due_utc IS NOT NULL
       AND p.next_action_due_utc < ?
       AND p.overdue_reminded_at IS NULL
     LIMIT 25`,
  )
    .bind(nowIso)
    .all<{
      id: string;
      owner_user_id: string | null;
      next_action: string | null;
      next_action_due_utc: string;
      event_title: string;
    }>();

  let overduePipelineReminded = 0;
  const overdueRows = overduePipelines.results ?? [];
  if (overdueRows.length > 0) {
    const remStmts: D1PreparedStatement[] = [];
    for (const row of overdueRows) {
      remStmts.push(
        env.DB.prepare(`UPDATE pipeline_items SET overdue_reminded_at = ? WHERE id = ?`).bind(nowIso, row.id),
        env.DB.prepare(
          `INSERT INTO notifications (id, user_id, alert_type, severity, title, body, link_path, channel, created_at)
           VALUES (?, ?, 'pipeline_overdue_action', 'warning', ?, ?, '/pipeline', 'dashboard', ?)`,
        ).bind(
          generateId('ntf'),
          row.owner_user_id,
          `Overdue pipeline follow-up: ${row.event_title}`,
          `${row.next_action || 'Follow-up action'} was due on ${row.next_action_due_utc.slice(0, 10)}.`,
          nowIso,
        ),
      );
    }
    await env.DB.batch(remStmts);
    overduePipelineReminded = overdueRows.length;
  }

  // 4. Check crawler freshness (excluding watchdog/manual_dispatch bookkeeping rows)
  const lastCrawl = await env.DB.prepare(
    `SELECT finished_at
     FROM job_runs
     WHERE status IN ('succeeded', 'partial')
       AND job_type NOT IN ('dispatcher_watchdog', 'manual_dispatch')
     ORDER BY finished_at DESC
     LIMIT 1`,
  ).first<{ finished_at: string | null }>();

  const hoursOld = lastCrawl?.finished_at
    ? (now.getTime() - new Date(lastCrawl.finished_at).getTime()) / 3_600_000
    : Infinity;

  const isStale = hoursOld > 36;
  let autoDispatchedGithub = false;

  if (isStale) {
    if (
      env.GITHUB_DISPATCH_ENABLED === 'true' &&
      env.GITHUB_DISPATCH_TOKEN &&
      env.GITHUB_REPO_SLUG
    ) {
      const snapshot = await getQuotaSnapshot(env.DB, now);
      const gate = evaluateCrawlerWriteGate(snapshot);
      if (gate.allowed) {
        try {
          const ghRes = await fetch(
            `https://api.github.com/repos/${env.GITHUB_REPO_SLUG}/actions/workflows/crawl.yml/dispatches`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
                Accept: 'application/vnd.github+json',
                'Content-Type': 'application/json',
                'User-Agent': 'AirbornEventIntelligence/1.1',
              },
              body: JSON.stringify({ ref: 'main', inputs: { run_type: 'crawl_daily' } }),
              signal: AbortSignal.timeout(4000),
            },
          );
          autoDispatchedGithub = ghRes.ok;
        } catch {
          autoDispatchedGithub = false;
        }
      }
    }

    await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, alert_type, severity, title, body, link_path, channel, created_at)
       VALUES (?, NULL, 'crawl_stale_watchdog', 'warning', ?, ?, '/sources', 'dashboard', ?)`,
    )
      .bind(
        generateId('ntf'),
        'Crawler Watchdog: No crawl in over 36 hours',
        `Last successful crawl is ${Number.isFinite(hoursOld) ? `${hoursOld.toFixed(1)}h` : 'unknown'} old.${
          autoDispatchedGithub
            ? ' Auto-dispatched GitHub Actions crawl.yml recovery run.'
            : ' Check GitHub Actions schedule or trigger manual dispatch.'
        }`,
        nowIso,
      )
      .run();
  }

  const summary: WatchdogSummary = {
    stale: isStale,
    hours_old: Number.isFinite(hoursOld) ? Number(hoursOld.toFixed(2)) : null,
    past_events_completed: pastEventsCompleted,
    dpdp_organizers_redacted: dpdpOrganizersRedacted,
    expired_sessions_pruned: expiredSessionsPruned,
    overdue_pipeline_reminded: overduePipelineReminded,
    auto_dispatched_github: autoDispatchedGithub,
  };

  const totalWrites =
    (isStale ? 1 : 0) +
    pastEventsCompleted +
    dpdpOrganizersRedacted * 2 +
    (expiredSessionsPruned > 0 ? 1 : 0) +
    overduePipelineReminded * 2 +
    1;

  await env.DB.prepare(
    `INSERT INTO job_runs (id, job_type, trigger_source, status, items_processed, items_written, response_summary_json, started_at, finished_at)
     VALUES (?, 'dispatcher_watchdog', 'worker_cron_6h', 'succeeded', 1, ?, ?, ?, ?)`,
  )
    .bind(generateId('job'), totalWrites, JSON.stringify(summary), nowIso, nowIso)
    .run();

  await recordQuotaUsage(env.DB, { d1_reads: 4, d1_writes: totalWrites }, now);

  return summary;
}

export default {
  fetch: app.fetch,
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runDispatcherWatchdog(env, new Date(controller.scheduledTime)));
  },
};
