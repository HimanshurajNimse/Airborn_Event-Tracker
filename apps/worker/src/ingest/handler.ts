import { IngestBatchPayloadSchema, type IngestEventItem } from '@airborn/shared';
import type { Context } from 'hono';
import {
  evaluateCrawlerWriteGate,
  getQuotaSnapshot,
  recordQuotaUsage,
} from '../governor/quota';
import { generateId, verifyIngestHmac } from '../lib/crypto';
import type { AppContext } from '../types';

function computeCompleteness(item: IngestEventItem): number {
  const checks = [
    Boolean(item.title),
    Boolean(item.description_extract),
    Boolean(item.city),
    Boolean(item.venue_name),
    Boolean(item.start_at_utc),
    Boolean(item.registration_deadline_utc),
    Boolean(item.organizer?.name),
    Boolean(item.organizer?.public_business_email || item.organizer?.public_business_phone),
  ];
  const filled = checks.filter(Boolean).length;
  return Number((filled / checks.length).toFixed(2));
}

export async function handleSignedIngest(c: Context<AppContext>): Promise<Response> {
  const requestId = c.get('requestId');
  const rawBody = await c.req.text();

  // 1. HMAC-SHA256 + 300s replay verification
  const verification = await verifyIngestHmac({
    secret: c.env.INGEST_HMAC_SECRET,
    timestampHeader: c.req.header('X-Airborn-Timestamp'),
    signatureHeader: c.req.header('X-Airborn-Signature'),
    rawBody,
  });

  if (!verification.valid) {
    return c.json(
      {
        error: {
          code: 'INVALID_SIGNATURE',
          message: verification.reason ?? 'HMAC signature verification failed',
          request_id: requestId,
        },
      },
      401,
    );
  }

  // 2. JSON & Zod schema validation (including SSRF HTTPS checks)
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawBody);
  } catch {
    return c.json(
      { error: { code: 'INVALID_JSON', message: 'Malformed JSON body', request_id: requestId } },
      400,
    );
  }

  const parsed = IngestBatchPayloadSchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Ingest payload failed schema validation',
          details: parsed.error.issues,
          request_id: requestId,
        },
      },
      422,
    );
  }

  const payload = parsed.data;
  const headerIdempotencyKey = c.req.header('Idempotency-Key');
  if (headerIdempotencyKey && headerIdempotencyKey !== payload.idempotency_key) {
    return c.json(
      {
        error: {
          code: 'IDEMPOTENCY_MISMATCH',
          message: 'Idempotency-Key header must match payload.idempotency_key',
          request_id: requestId,
        },
      },
      400,
    );
  }

  const db = c.env.DB;

  // 3. Idempotency lookup in job_runs
  const existingRun = await db
    .prepare(
      `SELECT id, status, items_processed, items_written, response_summary_json
       FROM job_runs
       WHERE idempotency_key = ?
       LIMIT 1`,
    )
    .bind(payload.idempotency_key)
    .first<{
      id: string;
      status: string;
      items_processed: number;
      items_written: number;
      response_summary_json: string;
    }>();

  if (existingRun) {
    return c.json(
      {
        ok: true,
        idempotent_replay: true,
        job_run_id: existingRun.id,
        status: existingRun.status,
        summary: JSON.parse(existingRun.response_summary_json || '{}'),
        request_id: requestId,
      },
      200,
    );
  }

  // 4. Mandatory Quota Governor check
  const snapshot = await getQuotaSnapshot(db);
  const gate = evaluateCrawlerWriteGate(snapshot);
  if (!gate.allowed) {
    return c.json(
      {
        ok: false,
        quota_state: snapshot.metrics.d1_writes.state,
        error: {
          code: gate.code,
          message: gate.message,
          resets_at_utc: snapshot.resets_at_utc,
          request_id: requestId,
        },
      },
      429,
    );
  }

  // 5. Source Governance Gate: load approved & enabled source IDs
  const sourcesRes = await db
    .prepare(
      `SELECT id, permission_status, is_enabled, priority_tier
       FROM source_registry`,
    )
    .all<{
      id: string;
      permission_status: string;
      is_enabled: number;
      priority_tier: 'high' | 'low';
    }>();
  const sourceMap = new Map((sourcesRes.results ?? []).map((s) => [s.id, s]));

  const nowIso = new Date().toISOString();
  let rowsRead = (sourcesRes.meta?.rows_read ?? 0) + 2;
  let rowsWritten = 0;
  let upsertedEvents = 0;
  let skippedUnchanged = 0;
  let deferredLowPriority = 0;
  let rejectedUnapprovedSources = 0;

  for (const item of payload.events) {
    const src = sourceMap.get(item.source_registry_id);
    if (!src || src.permission_status !== 'approved' || src.is_enabled !== 1) {
      rejectedUnapprovedSources++;
      continue;
    }

    const effectiveTier = src.priority_tier ?? item.source_priority_tier;
    if (gate.deferLowPriorityOnly && effectiveTier === 'low') {
      deferredLowPriority++;
      continue;
    }

    const effectiveVerificationStatus = item.is_conflicting
      ? 'needs_verification'
      : (item.verification_status ?? 'unverified');

    // Check existing event & source hash to skip unchanged content (protects D1 write budget!)
    const existingEvent = await db
      .prepare(
        `SELECT e.id, e.cluster_id, e.title, e.venue_name, e.start_at_utc, e.status, e.verification_status,
                es.content_hash, es.diff_history_json
         FROM events e
         LEFT JOIN event_sources es ON es.event_id = e.id AND es.source_url = ?
         WHERE e.external_key = ?
         LIMIT 1`,
      )
      .bind(item.source_url, item.external_key)
      .first<{
        id: string;
        cluster_id: string | null;
        title: string;
        venue_name: string | null;
        start_at_utc: string | null;
        status: string;
        verification_status: string;
        content_hash: string | null;
        diff_history_json: string | null;
      }>();

    rowsRead += 1;

    if (
      existingEvent &&
      existingEvent.content_hash === item.content_hash &&
      item.additional_sources.length === 0 &&
      existingEvent.status === item.status &&
      existingEvent.verification_status === effectiveVerificationStatus
    ) {
      skippedUnchanged++;
      continue;
    }

    const eventId = existingEvent?.id ?? generateId('evt');
    const clusterId = existingEvent?.cluster_id ?? generateId('clu');
    const totalSourceCount = 1 + item.additional_sources.length;
    let organizerId: string | null = null;
    let organizerNameForFts = '';

    const batchStmts: D1PreparedStatement[] = [];

    if (item.organizer) {
      const existingOrg = await db
        .prepare('SELECT id FROM organizers WHERE normalized_name = ? LIMIT 1')
        .bind(item.organizer.normalized_name)
        .first<{ id: string }>();
      rowsRead += 1;

      organizerId = existingOrg?.id ?? generateId('org');
      organizerNameForFts = item.organizer.name;
      const retentionExpires = new Date(Date.now() + 365 * 86_400_000).toISOString();

      batchStmts.push(
        db
          .prepare(
            `INSERT INTO organizers (
               id, name, normalized_name, website_url, public_business_email, public_business_phone,
               phone_source_url, phone_permitted_whatsapp, city, credibility_score, retention_expires_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(normalized_name) DO UPDATE SET
               website_url = COALESCE(excluded.website_url, organizers.website_url),
               public_business_email = COALESCE(excluded.public_business_email, organizers.public_business_email),
               public_business_phone = COALESCE(excluded.public_business_phone, organizers.public_business_phone),
               phone_source_url = COALESCE(excluded.phone_source_url, organizers.phone_source_url),
               phone_permitted_whatsapp = excluded.phone_permitted_whatsapp,
               credibility_score = COALESCE(excluded.credibility_score, organizers.credibility_score),
               updated_at = excluded.updated_at`,
          )
          .bind(
            organizerId,
            item.organizer.name,
            item.organizer.normalized_name,
            item.organizer.website_url ?? null,
            item.organizer.public_business_email ?? null,
            item.organizer.public_business_phone ?? null,
            item.organizer.phone_source_url ?? null,
            item.organizer.phone_permitted_whatsapp ? 1 : 0,
            item.organizer.city ?? item.city,
            item.organizer.credibility_score ?? null,
            retentionExpires,
            nowIso,
            nowIso,
          ),
      );
    }

    batchStmts.push(
      db
        .prepare(
          `INSERT INTO event_clusters (id, canonical_event_id, match_confidence, duplicate_count, conflict_fields_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             match_confidence = excluded.match_confidence,
             duplicate_count = MAX(event_clusters.duplicate_count, excluded.duplicate_count),
             conflict_fields_json = excluded.conflict_fields_json,
             updated_at = excluded.updated_at`,
        )
        .bind(
          clusterId,
          eventId,
          item.match_confidence,
          item.duplicate_count,
          JSON.stringify(item.conflict_fields ?? {}),
          nowIso,
          nowIso,
        ),
    );

    const completeness = computeCompleteness(item);
    batchStmts.push(
      db
        .prepare(
          `INSERT INTO events (
             id, external_key, cluster_id, title, normalized_stem, description_extract,
             city, venue_name, address, start_at_utc, end_at_utc,
             registration_opens_at_utc, registration_deadline_utc, status, is_conflicting,
             primary_url, registration_url, completeness_ratio, source_count,
             verification_status, last_verified_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(external_key) DO UPDATE SET
             cluster_id = COALESCE(events.cluster_id, excluded.cluster_id),
             title = excluded.title,
             description_extract = COALESCE(excluded.description_extract, events.description_extract),
             city = excluded.city,
             venue_name = COALESCE(excluded.venue_name, events.venue_name),
             address = COALESCE(excluded.address, events.address),
             start_at_utc = COALESCE(excluded.start_at_utc, events.start_at_utc),
             end_at_utc = COALESCE(excluded.end_at_utc, events.end_at_utc),
             registration_opens_at_utc = COALESCE(excluded.registration_opens_at_utc, events.registration_opens_at_utc),
             registration_deadline_utc = COALESCE(excluded.registration_deadline_utc, events.registration_deadline_utc),
             status = excluded.status,
             is_conflicting = excluded.is_conflicting,
             primary_url = excluded.primary_url,
             registration_url = COALESCE(excluded.registration_url, events.registration_url),
             completeness_ratio = excluded.completeness_ratio,
             source_count = MAX(events.source_count, excluded.source_count),
             verification_status = CASE
               WHEN events.verification_status = 'verified' AND excluded.is_conflicting = 0 THEN 'verified'
               ELSE excluded.verification_status
             END,
             last_verified_at = excluded.last_verified_at,
             updated_at = excluded.updated_at`,
        )
        .bind(
          eventId,
          item.external_key,
          clusterId,
          item.title,
          item.normalized_stem,
          item.description_extract ?? null,
          item.city,
          item.venue_name ?? null,
          item.address ?? null,
          item.start_at_utc ?? null,
          item.end_at_utc ?? null,
          item.registration_opens_at_utc ?? null,
          item.registration_deadline_utc ?? null,
          item.status,
          item.is_conflicting ? 1 : 0,
          item.primary_url,
          item.registration_url ?? null,
          completeness,
          totalSourceCount,
          effectiveVerificationStatus,
          nowIso,
          nowIso,
          nowIso,
        ),
    );

    // Store field diff rather than full HTML snapshot (PRD Section 6)
    const prevDiffs: Array<Record<string, unknown>> = existingEvent?.diff_history_json
      ? (JSON.parse(existingEvent.diff_history_json) as Array<Record<string, unknown>>)
      : [];
    if (existingEvent) {
      const changed: Record<string, [unknown, unknown]> = {};
      if (existingEvent.title !== item.title) changed.title = [existingEvent.title, item.title];
      if (existingEvent.venue_name !== (item.venue_name ?? null))
        changed.venue_name = [existingEvent.venue_name, item.venue_name ?? null];
      if (existingEvent.start_at_utc !== (item.start_at_utc ?? null))
        changed.start_at_utc = [existingEvent.start_at_utc, item.start_at_utc ?? null];
      if (Object.keys(changed).length > 0) {
        prevDiffs.push({ at: nowIso, changes: changed });
      }
    }

    batchStmts.push(
      db
        .prepare(
          `INSERT INTO event_sources (
             id, event_id, source_registry_id, source_url, retrieval_method, content_hash,
             etag, last_modified, field_provenance_json, diff_history_json, fetched_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(event_id, source_url) DO UPDATE SET
             content_hash = excluded.content_hash,
             etag = excluded.etag,
             last_modified = excluded.last_modified,
             field_provenance_json = excluded.field_provenance_json,
             diff_history_json = excluded.diff_history_json,
             fetched_at = excluded.fetched_at`,
        )
        .bind(
          generateId('esrc'),
          eventId,
          item.source_registry_id,
          item.source_url,
          item.retrieval_method,
          item.content_hash,
          item.etag ?? null,
          item.last_modified ?? null,
          JSON.stringify(item.field_provenance),
          JSON.stringify(prevDiffs.slice(-10)),
          nowIso,
          nowIso,
        ),
    );

    for (const extraSrc of item.additional_sources) {
      const approvedExtra = sourceMap.get(extraSrc.source_registry_id);
      if (!approvedExtra || approvedExtra.permission_status !== 'approved') continue;
      batchStmts.push(
        db
          .prepare(
            `INSERT INTO event_sources (
               id, event_id, source_registry_id, source_url, retrieval_method, content_hash,
               etag, last_modified, field_provenance_json, diff_history_json, fetched_at, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)
             ON CONFLICT(event_id, source_url) DO UPDATE SET
               content_hash = excluded.content_hash,
               etag = excluded.etag,
               last_modified = excluded.last_modified,
               field_provenance_json = excluded.field_provenance_json,
               fetched_at = excluded.fetched_at`,
          )
          .bind(
            generateId('esrc'),
            eventId,
            extraSrc.source_registry_id,
            extraSrc.source_url,
            extraSrc.retrieval_method,
            extraSrc.content_hash,
            extraSrc.etag ?? null,
            extraSrc.last_modified ?? null,
            JSON.stringify(extraSrc.field_provenance),
            nowIso,
            nowIso,
          ),
      );
    }

    for (const cat of item.categories) {
      batchStmts.push(
        db
          .prepare(
            `INSERT OR REPLACE INTO event_categories (event_id, category, is_primary, source_attribution, confidence)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(eventId, cat.category, cat.is_primary ? 1 : 0, item.source_url, cat.confidence),
      );
    }

    if (organizerId) {
      batchStmts.push(
        db
          .prepare(
            `INSERT OR REPLACE INTO event_organizers (event_id, organizer_id, role, source_url)
             VALUES (?, ?, 'primary_organizer', ?)`,
          )
          .bind(eventId, organizerId, item.source_url),
      );
    }

    if (item.opportunities.length > 0) {
      // Clear stale unverified crawler snippets for this source URL on refresh while preserving human-verified rows
      batchStmts.push(
        db
          .prepare(
            `DELETE FROM sponsorship_opportunities
             WHERE event_id = ? AND source_url = ? AND verification_status = 'unverified'`,
          )
          .bind(eventId, item.source_url),
      );
    }

    for (const opp of item.opportunities) {
      batchStmts.push(
        db
          .prepare(
            `INSERT INTO sponsorship_opportunities (
               id, event_id, opportunity_type, evidence_class, evidence_text, source_url,
               historical_sponsors_json, detected_at, confidence, verification_status, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unverified', ?, ?)`,
          )
          .bind(
            generateId('opp'),
            eventId,
            opp.opportunity_type,
            opp.evidence_class,
            opp.evidence_text,
            opp.source_url,
            JSON.stringify(opp.historical_sponsors),
            nowIso,
            opp.confidence,
            nowIso,
            nowIso,
          ),
      );
    }

    // Keep source_count strictly equal to distinct event_sources rows across separate crawl runs
    batchStmts.push(
      db
        .prepare(
          `UPDATE events
           SET source_count = (SELECT COUNT(*) FROM event_sources WHERE event_id = ?)
           WHERE id = ?`,
        )
        .bind(eventId, eventId),
    );

    // Update source_registry last_success_at
    batchStmts.push(
      db
        .prepare(
          `UPDATE source_registry
           SET last_success_at = ?, last_checked_at = ?, consecutive_failures = 0, paused_reason = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .bind(nowIso, nowIso, nowIso, item.source_registry_id),
    );

    // Sync FTS5 row
    batchStmts.push(db.prepare('DELETE FROM events_fts WHERE event_id = ?').bind(eventId));
    batchStmts.push(
      db
        .prepare(
          `INSERT INTO events_fts (event_id, title, description_extract, city, venue_name, categories_text, organizer_names)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          eventId,
          item.title,
          item.description_extract ?? '',
          item.city,
          item.venue_name ?? '',
          item.categories.map((cat) => cat.category).join(' '),
          organizerNameForFts,
        ),
    );

    const batchResults = await db.batch(batchStmts);
    for (const r of batchResults) {
      rowsRead += r.meta?.rows_read ?? 0;
      rowsWritten += r.meta?.rows_written ?? 0;
    }
    upsertedEvents++;
  }

  // Record source failures with exponential backoff & auto-pause after 5 consecutive failures (PRD Sec 18)
  if (payload.source_errors.length > 0) {
    const errStmts = payload.source_errors.map((se) =>
      db
        .prepare(
          `UPDATE source_registry
           SET consecutive_failures = consecutive_failures + 1,
               last_checked_at = ?,
               paused_reason = CASE WHEN consecutive_failures + 1 >= 5 THEN ? ELSE paused_reason END,
               is_enabled = CASE WHEN consecutive_failures + 1 >= 5 THEN 0 ELSE is_enabled END,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(nowIso, `Auto-paused after 5 consecutive failures: ${se.error_message}`, nowIso, se.source_registry_id),
    );
    const errRes = await db.batch(errStmts);
    for (const r of errRes) {
      rowsWritten += r.meta?.rows_written ?? 0;
    }
  }

  const duplicatesMergedTotal = payload.events.reduce(
    (sum, item) => sum + Math.max(0, (item.duplicate_count ?? 1) - 1),
    0,
  );

  const summary = {
    received: payload.events.length,
    upserted: upsertedEvents,
    duplicates_merged: duplicatesMergedTotal,
    duplicate_rate: payload.duplicate_rate,
    skipped_unchanged: skippedUnchanged,
    deferred_low_priority: deferredLowPriority,
    rejected_unapproved_sources: rejectedUnapprovedSources,
    quota_gate: gate.code,
  };

  const jobRunId = generateId('job');
  const jobStatus =
    deferredLowPriority > 0 ? 'deferred' : payload.source_errors.length > 0 ? 'partial' : 'succeeded';

  const runRes = await db.batch([
    db
      .prepare(
        `INSERT INTO job_runs (
           id, job_type, idempotency_key, trigger_source, status,
           items_processed, items_written, duplicates_merged, response_summary_json, errors_json, started_at, finished_at
         ) VALUES (?, ?, ?, 'signed_ingest', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        jobRunId,
        payload.run_type,
        payload.idempotency_key,
        jobStatus,
        payload.events.length,
        upsertedEvents,
        duplicatesMergedTotal,
        JSON.stringify(summary),
        JSON.stringify(payload.source_errors),
        payload.sent_at_utc,
        nowIso,
      ),
    db
      .prepare(
        `INSERT INTO discovery_runs (
           id, run_type, trigger_source, status, sources_checked,
           events_discovered, events_updated, duplicates_merged, duplicate_rate, errors_json, started_at, finished_at
         ) VALUES (?, ?, 'signed_ingest', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        generateId('drun'),
        payload.run_type,
        jobStatus,
        new Set(payload.events.map((e) => e.source_registry_id)).size,
        upsertedEvents,
        upsertedEvents,
        duplicatesMergedTotal,
        payload.duplicate_rate,
        JSON.stringify(payload.source_errors),
        payload.sent_at_utc,
        nowIso,
      ),
  ]);

  for (const r of runRes) {
    rowsWritten += r.meta?.rows_written ?? 0;
  }

  await recordQuotaUsage(db, {
    d1_reads: rowsRead,
    d1_writes: rowsWritten,
    workers_requests: 1,
  });

  return c.json(
    {
      ok: true,
      idempotent_replay: false,
      job_run_id: jobRunId,
      status: jobStatus,
      summary,
      request_id: requestId,
    },
    gate.httpStatus,
  );
}
