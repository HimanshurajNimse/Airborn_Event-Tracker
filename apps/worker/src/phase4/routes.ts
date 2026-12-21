import {
  CalendarTokenCreateSchema,
  CreateOutreachRecordSchema,
  CreatePipelineItemSchema,
  CreatePitchDraftSchema,
  ModerateSubmissionSchema,
  PatchPitchDraftSchema,
  PipelinePatchSchema,
  PublicSubmissionSchema,
  TelegramAlertPrefsSchema,
  type PitchTemplateKey,
} from '@airborn/shared';
import type { Hono } from 'hono';
import { requireRole } from '../auth/session';
import { getQuotaSnapshot, recordQuotaUsage } from '../governor/quota';
import { writeAuditLog } from '../lib/audit';
import { generateId, generateSecureToken, sha256Hex, timingSafeEqualStr } from '../lib/crypto';
import type { AppContext } from '../types';

function formatIstCalendarDate(utcIso: string | null | undefined): string {
  if (!utcIso) return 'upcoming edition (date TBC)';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(utcIso));
  } catch {
    return utcIso;
  }
}

function formatIcsUtcStamp(utcIso: string): string {
  const dt = new Date(utcIso);
  if (Number.isNaN(dt.getTime())) return '20270101T000000Z';
  return dt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function buildDeterministicPitchDraft(params: {
  templateKey: PitchTemplateKey;
  eventTitle: string;
  city: string;
  venueName: string | null;
  startAtUtc: string | null;
  organizerName: string | null;
  primaryUrl: string;
  opportunityType: string | null;
  opportunityEvidence: string | null;
  opportunitySourceUrl: string | null;
  offerSummary: string;
}): { body: string; sourcedStats: Array<{ fact: string; source_url: string }> } {
  const dateLabel = formatIstCalendarDate(params.startAtUtc);
  const greeting = params.organizerName ? `Hi ${params.organizerName} team,` : 'Hi Organizing Team,';
  const venueClause = params.venueName ? ` at ${params.venueName}` : '';
  const oppLabel = params.opportunityType ? params.opportunityType.replace(/_/g, ' ') : 'brand partnership';

  const sourcedStats: Array<{ fact: string; source_url: string }> = [
    {
      fact: `Event listing: ${params.eventTitle} (${params.city}${venueClause}) — ${dateLabel}`,
      source_url: params.primaryUrl,
    },
  ];
  if (params.opportunityEvidence && params.opportunitySourceUrl) {
    sourcedStats.push({
      fact: `Sponsorship signal (${oppLabel}): ${params.opportunityEvidence.slice(0, 180)}`,
      source_url: params.opportunitySourceUrl,
    });
  }

  let subject = `Partnership Inquiry — Airborn × ${params.eventTitle}`;
  let angleLine = `We would love to explore a ${oppLabel} collaboration for ${params.eventTitle} (${params.city}, ${dateLabel}).`;

  if (params.templateKey === 'apparel_partner_intro') {
    subject = `Official Apparel Partner Inquiry — Airborn × ${params.eventTitle}`;
    angleLine = `Airborn designs technical outdoor & endurance apparel in Maharashtra, and we would love to discuss partnering as an Apparel / Finisher Jersey Partner for ${params.eventTitle} in ${params.city} (${dateLabel}${venueClause}).`;
  } else if (params.templateKey === 'merchandise_finisher_kit') {
    subject = `Finisher Kit & Volunteer Apparel Collaboration — Airborn × ${params.eventTitle}`;
    angleLine = `We noticed ${params.eventTitle} (${params.city}, ${dateLabel}) and would love to explore supplying technical finisher tees, crew kits, or race-day merchandise tailored to your athletes.`;
  } else if (params.templateKey === 'community_activation') {
    subject = `Community & Expo Activation Inquiry — Airborn × ${params.eventTitle}`;
    angleLine = `We are building an active outdoor community across Nashik, Mumbai, and Pune and would love to explore an expo stall, product trial zone, or community activation for ${params.eventTitle} (${params.city}, ${dateLabel}).`;
  } else if (params.templateKey === 'title_or_associate_inquiry') {
    subject = `Sponsorship Prospectus Request — Airborn × ${params.eventTitle}`;
    angleLine = `Could you please share the official sponsorship prospectus and available partner tiers for ${params.eventTitle} (${params.city}, ${dateLabel})?`;
  }

  const evidenceNote = params.opportunityEvidence
    ? `\nReference noted on your public event page: "${params.opportunityEvidence.slice(0, 160)}"\n`
    : '\n';

  const body = [
    `Subject: ${subject}`,
    '',
    greeting,
    '',
    angleLine,
    evidenceNote.trimEnd(),
    `Proposed Airborn value & offer:`,
    params.offerSummary.trim(),
    '',
    'Could we schedule a quick 15-minute call this week or review your latest partner deck?',
    '',
    'Warm regards,',
    'Partnerships Team — AIRBORN',
    `Event Reference: ${params.primaryUrl}`,
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');

  return { body, sourcedStats };
}

export function registerPhase4Routes(app: Hono<AppContext>): void {
  // =========================================================================
  // 1. SPONSORSHIP PIPELINE KANBAN & OUTREACH LOGS
  // =========================================================================

  app.get('/api/v1/pipeline', requireRole('viewer'), async (c) => {
    const nowIso = new Date().toISOString();
    const [itemsRes, usersRes] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT
           p.id, p.event_id, p.opportunity_id, p.stage, p.owner_user_id,
           p.next_action, p.next_action_due_utc, p.overdue_reminded_at, p.notes,
           p.position, p.created_at, p.updated_at,
           e.title AS event_title, e.city AS event_city, e.start_at_utc AS event_start_at_utc,
           e.status AS event_status, e.primary_url AS event_primary_url,
           u.name AS owner_name, u.email AS owner_email,
           so.opportunity_type, so.evidence_class, so.evidence_text,
           (SELECT o.id FROM event_organizers eo JOIN organizers o ON o.id = eo.organizer_id WHERE eo.event_id = p.event_id LIMIT 1) AS organizer_id,
           (SELECT o.name FROM event_organizers eo JOIN organizers o ON o.id = eo.organizer_id WHERE eo.event_id = p.event_id LIMIT 1) AS organizer_name,
           (SELECT o.public_business_email FROM event_organizers eo JOIN organizers o ON o.id = eo.organizer_id WHERE eo.event_id = p.event_id LIMIT 1) AS organizer_email,
           (SELECT o.public_business_phone FROM event_organizers eo JOIN organizers o ON o.id = eo.organizer_id WHERE eo.event_id = p.event_id LIMIT 1) AS organizer_phone,
           (SELECT o.phone_permitted_whatsapp FROM event_organizers eo JOIN organizers o ON o.id = eo.organizer_id WHERE eo.event_id = p.event_id LIMIT 1) AS organizer_whatsapp,
           (SELECT COUNT(*) FROM outreach_records r WHERE r.pipeline_item_id = p.id OR r.event_id = p.event_id) AS outreach_count,
           (SELECT COUNT(*) FROM pitch_drafts d WHERE d.pipeline_item_id = p.id OR d.event_id = p.event_id) AS pitch_count
         FROM pipeline_items p
         JOIN events e ON e.id = p.event_id
         LEFT JOIN users u ON u.id = p.owner_user_id
         LEFT JOIN sponsorship_opportunities so ON so.id = p.opportunity_id
         WHERE p.deleted_at IS NULL AND e.deleted_at IS NULL
         ORDER BY p.position ASC, p.updated_at DESC
         LIMIT 200`,
      ),
      c.env.DB.prepare(
        `SELECT id, name, email, role FROM users WHERE deleted_at IS NULL AND is_allowlisted = 1 ORDER BY name ASC`,
      ),
    ]);

    const items = ((itemsRes?.results ?? []) as Array<Record<string, unknown>>).map((row) => {
      const due = typeof row.next_action_due_utc === 'string' ? row.next_action_due_utc : null;
      const stage = String(row.stage || 'identified');
      const isClosed = stage === 'won' || stage === 'lost' || stage === 'not_now';
      const isOverdue = Boolean(due && !isClosed && due < nowIso);
      return {
        ...row,
        organizer_whatsapp: Number(row.organizer_whatsapp ?? 0) === 1,
        outreach_count: Number(row.outreach_count ?? 0),
        pitch_count: Number(row.pitch_count ?? 0),
        is_overdue: isOverdue,
      };
    });

    const overdueCount = items.filter((item) => item.is_overdue).length;
    await recordQuotaUsage(c.env.DB, { d1_reads: items.length + 2, workers_requests: 1 });

    return c.json({
      items,
      overdue_count: overdueCount,
      team_users: usersRes?.results ?? [],
      request_id: c.get('requestId'),
    });
  });

  app.post('/api/v1/pipeline', requireRole('planner'), async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreatePipelineItemSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid pipeline item payload',
            details: parsed.error.issues,
            request_id: c.get('requestId'),
          },
        },
        422,
      );
    }

    const d = parsed.data;
    const eventExists = await c.env.DB.prepare(`SELECT id, title FROM events WHERE id = ? AND deleted_at IS NULL LIMIT 1`)
      .bind(d.event_id)
      .first<{ id: string; title: string }>();
    if (!eventExists) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Event not found', request_id: c.get('requestId') } }, 404);
    }

    const existing = await c.env.DB.prepare(
      `SELECT id FROM pipeline_items WHERE event_id = ? AND deleted_at IS NULL LIMIT 1`,
    )
      .bind(d.event_id)
      .first<{ id: string }>();
    if (existing) {
      return c.json(
        {
          error: {
            code: 'PIPELINE_ITEM_EXISTS',
            message: 'This event is already tracked in the active sponsorship pipeline.',
            existing_id: existing.id,
            request_id: c.get('requestId'),
          },
        },
        409,
      );
    }

    const user = c.get('user')!;
    const id = generateId('pip');
    const nowIso = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO pipeline_items (
         id, event_id, opportunity_id, stage, owner_user_id,
         next_action, next_action_due_utc, notes, position, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
      .bind(
        id,
        d.event_id,
        d.opportunity_id ?? null,
        d.stage,
        d.owner_user_id ?? user.id,
        d.next_action ?? null,
        d.next_action_due_utc ?? null,
        d.notes ?? null,
        nowIso,
        nowIso,
      )
      .run();

    await writeAuditLog(c.env.DB, {
      actorUserId: user.id,
      action: 'pipeline.item_created',
      targetType: 'pipeline_item',
      targetId: id,
      metadata: { event_id: d.event_id, stage: d.stage },
      requestId: c.get('requestId'),
    });
    await recordQuotaUsage(c.env.DB, { d1_writes: 2, workers_requests: 1 });

    return c.json({ ok: true, id, request_id: c.get('requestId') }, 201);
  });

  app.patch('/api/v1/pipeline/:id', requireRole('planner'), async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const parsed = PipelinePatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid pipeline update payload',
            request_id: c.get('requestId'),
          },
        },
        422,
      );
    }

    const existing = await c.env.DB.prepare(
      `SELECT id, stage, next_action_due_utc FROM pipeline_items WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    )
      .bind(id)
      .first<{ id: string; stage: string; next_action_due_utc: string | null }>();
    if (!existing) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Pipeline item not found', request_id: c.get('requestId') } }, 404);
    }

    const d = parsed.data;
    const nowIso = new Date().toISOString();
    const sets: string[] = ['updated_at = ?'];
    const binds: unknown[] = [nowIso];

    if (d.stage !== undefined) {
      sets.push('stage = ?');
      binds.push(d.stage);
    }
    if (d.owner_user_id !== undefined) {
      sets.push('owner_user_id = ?');
      binds.push(d.owner_user_id);
    }
    if (d.next_action !== undefined) {
      sets.push('next_action = ?');
      binds.push(d.next_action);
    }
    if (d.next_action_due_utc !== undefined) {
      sets.push('next_action_due_utc = ?');
      binds.push(d.next_action_due_utc);
      // Reset overdue reminder flag if due date changed
      sets.push('overdue_reminded_at = NULL');
    }
    if (d.notes !== undefined) {
      sets.push('notes = ?');
      binds.push(d.notes);
    }
    binds.push(id);

    await c.env.DB.prepare(`UPDATE pipeline_items SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();

    await writeAuditLog(c.env.DB, {
      actorUserId: c.get('user')!.id,
      action: 'pipeline.item_updated',
      targetType: 'pipeline_item',
      targetId: id,
      metadata: { from_stage: existing.stage, to_stage: d.stage ?? existing.stage },
      requestId: c.get('requestId'),
    });
    await recordQuotaUsage(c.env.DB, { d1_writes: 2, workers_requests: 1 });

    return c.json({ ok: true, id, request_id: c.get('requestId') });
  });

  app.delete('/api/v1/pipeline/:id', requireRole('planner'), async (c) => {
    const id = c.req.param('id');
    const nowIso = new Date().toISOString();
    const res = await c.env.DB.prepare(
      `UPDATE pipeline_items SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
    )
      .bind(nowIso, nowIso, id)
      .run();
    if (!res.meta?.changes) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Pipeline item not found', request_id: c.get('requestId') } }, 404);
    }
    await writeAuditLog(c.env.DB, {
      actorUserId: c.get('user')!.id,
      action: 'pipeline.item_removed',
      targetType: 'pipeline_item',
      targetId: id,
      metadata: {},
      requestId: c.get('requestId'),
    });
    return c.json({ ok: true, id, request_id: c.get('requestId') });
  });

  app.get('/api/v1/pipeline/:id/outreach', requireRole('viewer'), async (c) => {
    const id = c.req.param('id');
    const item = await c.env.DB.prepare(`SELECT event_id FROM pipeline_items WHERE id = ? LIMIT 1`)
      .bind(id)
      .first<{ event_id: string }>();
    if (!item) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Pipeline item not found', request_id: c.get('requestId') } }, 404);
    }

    const res = await c.env.DB.prepare(
      `SELECT r.*, u.name AS user_name
       FROM outreach_records r
       LEFT JOIN users u ON u.id = r.user_id
       WHERE r.pipeline_item_id = ? OR r.event_id = ?
       ORDER BY r.contacted_at DESC
       LIMIT 50`,
    )
      .bind(id, item.event_id)
      .all();

    return c.json({ records: res.results ?? [], request_id: c.get('requestId') });
  });

  app.post('/api/v1/outreach', requireRole('planner'), async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreateOutreachRecordSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid outreach log payload',
            request_id: c.get('requestId'),
          },
        },
        422,
      );
    }

    const d = parsed.data;
    const user = c.get('user')!;
    const id = generateId('out');
    const nowIso = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO outreach_records (
         id, event_id, organizer_id, pipeline_item_id, user_id,
         channel, summary, contacted_at, response_status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        d.event_id,
        d.organizer_id ?? null,
        d.pipeline_item_id ?? null,
        user.id,
        d.channel,
        d.summary,
        d.contacted_at ?? nowIso,
        d.response_status,
        nowIso,
      )
      .run();

    await writeAuditLog(c.env.DB, {
      actorUserId: user.id,
      action: 'outreach.logged',
      targetType: 'outreach_record',
      targetId: id,
      metadata: { event_id: d.event_id, channel: d.channel, response_status: d.response_status },
      requestId: c.get('requestId'),
    });
    await recordQuotaUsage(c.env.DB, { d1_writes: 2, workers_requests: 1 });

    return c.json({ ok: true, id, request_id: c.get('requestId') }, 201);
  });

  // =========================================================================
  // 2. HUMAN-REVIEWED PITCH DRAFTS (SOURCED FACTS ONLY, NEVER AUTO-SENT)
  // =========================================================================

  app.get('/api/v1/pitches', requireRole('viewer'), async (c) => {
    const eventId = c.req.query('event_id');
    const pipelineId = c.req.query('pipeline_item_id');

    const where: string[] = [];
    const binds: unknown[] = [];
    if (eventId) {
      where.push('p.event_id = ?');
      binds.push(eventId);
    }
    if (pipelineId) {
      where.push('p.pipeline_item_id = ?');
      binds.push(pipelineId);
    }

    const sql = `SELECT p.*, e.title AS event_title, e.city AS event_city,
                        u1.name AS created_by_name, u2.name AS reviewed_by_name
                 FROM pitch_drafts p
                 JOIN events e ON e.id = p.event_id
                 LEFT JOIN users u1 ON u1.id = p.created_by
                 LEFT JOIN users u2 ON u2.id = p.reviewed_by
                 ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                 ORDER BY p.updated_at DESC
                 LIMIT 50`;

    const res = await c.env.DB.prepare(sql).bind(...binds).all<Record<string, unknown>>();
    const drafts = (res.results ?? []).map((row) => {
      let sourcedStats: Array<{ fact: string; source_url: string }> = [];
      try {
        sourcedStats = JSON.parse(String(row.sourced_stats_json || '[]'));
      } catch {
        sourcedStats = [];
      }
      return {
        ...row,
        is_ai_polished: Number(row.is_ai_polished ?? 0) === 1,
        sourced_stats: sourcedStats,
      };
    });

    return c.json({ drafts, request_id: c.get('requestId') });
  });

  app.post('/api/v1/pitches', requireRole('planner'), async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreatePitchDraftSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid pitch draft payload',
            request_id: c.get('requestId'),
          },
        },
        422,
      );
    }

    const d = parsed.data;
    const ev = await c.env.DB.prepare(
      `SELECT id, title, city, venue_name, start_at_utc, primary_url
       FROM events
       WHERE id = ? AND deleted_at IS NULL
       LIMIT 1`,
    )
      .bind(d.event_id)
      .first<{
        id: string;
        title: string;
        city: string;
        venue_name: string | null;
        start_at_utc: string | null;
        primary_url: string;
      }>();
    if (!ev) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Event not found', request_id: c.get('requestId') } }, 404);
    }

    const [orgRow, oppRow] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT o.id, o.name
         FROM event_organizers eo
         JOIN organizers o ON o.id = eo.organizer_id
         WHERE eo.event_id = ? AND o.deleted_at IS NULL
         LIMIT 1`,
      ).bind(ev.id),
      c.env.DB.prepare(
        `SELECT opportunity_type, evidence_text, source_url
         FROM sponsorship_opportunities
         WHERE event_id = ? AND deleted_at IS NULL AND verification_status != 'rejected'
         ORDER BY confidence DESC
         LIMIT 1`,
      ).bind(ev.id),
    ]);

    const organizer = (orgRow?.results?.[0] as { id: string; name: string } | undefined) ?? null;
    const opp =
      (oppRow?.results?.[0] as
        | { opportunity_type: string; evidence_text: string; source_url: string }
        | undefined) ?? null;

    const { body: generatedBody, sourcedStats } = buildDeterministicPitchDraft({
      templateKey: d.template_key,
      eventTitle: ev.title,
      city: ev.city,
      venueName: ev.venue_name,
      startAtUtc: ev.start_at_utc,
      organizerName: organizer?.name ?? null,
      primaryUrl: ev.primary_url,
      opportunityType: opp?.opportunity_type ?? null,
      opportunityEvidence: opp?.evidence_text ?? null,
      opportunitySourceUrl: opp?.source_url ?? null,
      offerSummary: d.offer_summary,
    });

    // Optional AI polish stays strictly disabled when AI_ENABLED !== 'true' (zero-cost deterministic default)
    const isAiPolished = false;
    const user = c.get('user')!;
    const id = generateId('pit');
    const nowIso = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO pitch_drafts (
         id, event_id, organizer_id, pipeline_item_id, template_key,
         offer_summary, generated_body, is_ai_polished, sourced_stats_json,
         review_status, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
    )
      .bind(
        id,
        ev.id,
        d.organizer_id ?? organizer?.id ?? null,
        d.pipeline_item_id ?? null,
        d.template_key,
        d.offer_summary,
        generatedBody,
        isAiPolished ? 1 : 0,
        JSON.stringify(sourcedStats),
        user.id,
        nowIso,
        nowIso,
      )
      .run();

    await writeAuditLog(c.env.DB, {
      actorUserId: user.id,
      action: 'pitch_draft.created',
      targetType: 'pitch_draft',
      targetId: id,
      metadata: { event_id: ev.id, template_key: d.template_key, is_ai_polished: isAiPolished },
      requestId: c.get('requestId'),
    });
    await recordQuotaUsage(c.env.DB, { d1_writes: 2, workers_requests: 1 });

    return c.json(
      {
        ok: true,
        draft: {
          id,
          event_id: ev.id,
          template_key: d.template_key,
          offer_summary: d.offer_summary,
          generated_body: generatedBody,
          is_ai_polished: isAiPolished,
          sourced_stats: sourcedStats,
          review_status: 'draft',
          created_at: nowIso,
        },
        request_id: c.get('requestId'),
      },
      201,
    );
  });

  app.patch('/api/v1/pitches/:id', requireRole('planner'), async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const parsed = PatchPitchDraftSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid pitch draft update',
            request_id: c.get('requestId'),
          },
        },
        422,
      );
    }

    const existing = await c.env.DB.prepare(`SELECT id FROM pitch_drafts WHERE id = ? LIMIT 1`)
      .bind(id)
      .first<{ id: string }>();
    if (!existing) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Pitch draft not found', request_id: c.get('requestId') } }, 404);
    }

    const user = c.get('user')!;
    const nowIso = new Date().toISOString();
    const sets: string[] = ['updated_at = ?'];
    const binds: unknown[] = [nowIso];

    if (parsed.data.generated_body !== undefined) {
      sets.push('generated_body = ?');
      binds.push(parsed.data.generated_body);
    }
    if (parsed.data.review_status !== undefined) {
      sets.push('review_status = ?');
      binds.push(parsed.data.review_status);
      if (parsed.data.review_status === 'reviewed' || parsed.data.review_status === 'used') {
        sets.push('reviewed_by = ?');
        binds.push(user.id);
      }
    }
    binds.push(id);

    await c.env.DB.prepare(`UPDATE pitch_drafts SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();

    await writeAuditLog(c.env.DB, {
      actorUserId: user.id,
      action: 'pitch_draft.updated',
      targetType: 'pitch_draft',
      targetId: id,
      metadata: { review_status: parsed.data.review_status ?? 'unchanged' },
      requestId: c.get('requestId'),
    });

    return c.json({ ok: true, id, request_id: c.get('requestId') });
  });

  // =========================================================================
  // 3. PUBLIC ORGANIZER /submit PORTAL & STAFF MODERATION QUEUE
  // =========================================================================

  app.post('/api/v1/submissions', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = PublicSubmissionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Please complete all required submission fields.',
            details: parsed.error.issues,
            request_id: c.get('requestId'),
          },
        },
        422,
      );
    }

    const d = parsed.data;
    // 1. Silent honeypot trap: bots filling hidden field get 202 without writing to D1
    if (d.website_hp && d.website_hp.trim().length > 0) {
      return c.json(
        {
          ok: true,
          status: 'pending_review',
          message: 'Thank you. Your event submission has been received for moderation.',
          request_id: c.get('requestId'),
        },
        202,
      );
    }

    // 2. Optional Free Cloudflare Turnstile verification when TURNSTILE_ENABLED='true'
    if (c.env.TURNSTILE_ENABLED === 'true') {
      if (!d.turnstile_token || !c.env.TURNSTILE_SECRET_KEY) {
        return c.json(
          {
            error: {
              code: 'TURNSTILE_REQUIRED',
              message: 'Human verification check is required before submitting.',
              request_id: c.get('requestId'),
            },
          },
          400,
        );
      }
      const verifyForm = new URLSearchParams();
      verifyForm.set('secret', c.env.TURNSTILE_SECRET_KEY);
      verifyForm.set('response', d.turnstile_token);
      const tsRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: verifyForm,
      });
      const tsJson = (await tsRes.json().catch(() => ({ success: false }))) as { success?: boolean };
      if (!tsJson.success) {
        return c.json(
          {
            error: {
              code: 'TURNSTILE_FAILED',
              message: 'Anti-abuse verification failed. Please retry.',
              request_id: c.get('requestId'),
            },
          },
          403,
        );
      }
    }

    // 3. Per-IP-hash sliding 1-hour rate limit (max 5 submissions/hour)
    const clientIp = c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For') ?? 'local-dev';
    const ipHash = (await sha256Hex(clientIp)).slice(0, 20);
    const oneHourAgoIso = new Date(Date.now() - 3_600_000).toISOString();
    const recentCount = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM submissions WHERE submitter_ip_hash = ? AND created_at >= ?`,
    )
      .bind(ipHash, oneHourAgoIso)
      .first<{ cnt: number }>();

    if ((recentCount?.cnt ?? 0) >= 5) {
      return c.json(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many submissions from this network in the last hour. Please try again later.',
            request_id: c.get('requestId'),
          },
        },
        429,
      );
    }

    // 4. Insert strictly into pending moderation queue (NEVER auto-publish to events)
    const id = generateId('sub');
    const nowIso = new Date().toISOString();
    await c.env.DB.prepare(
      `INSERT INTO submissions (
         id, event_title, city, venue_name, start_date, end_date, category,
         organizer_name, business_email, business_phone, website_url,
         sponsorship_package_details, consent_dpdp, moderation_status,
         submitter_ip_hash, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
    )
      .bind(
        id,
        d.event_title.trim(),
        d.city.trim(),
        d.venue_name?.trim() || null,
        d.start_date?.trim() || null,
        d.end_date?.trim() || null,
        d.category.trim(),
        d.organizer_name.trim(),
        d.business_email.trim().toLowerCase(),
        d.business_phone?.trim() || null,
        d.website_url?.trim() || null,
        d.sponsorship_package_details?.trim() || null,
        ipHash,
        nowIso,
      )
      .run();

    await recordQuotaUsage(c.env.DB, { d1_writes: 1, workers_requests: 1 });

    return c.json(
      {
        ok: true,
        submission_id: id,
        moderation_status: 'pending',
        message: 'Submission received. Our partnerships team will verify and moderate before publishing.',
        request_id: c.get('requestId'),
      },
      201,
    );
  });

  app.get('/api/v1/submissions', requireRole('planner'), async (c) => {
    const status = c.req.query('status');
    const whereClause =
      status && ['pending', 'approved', 'rejected', 'spam'].includes(status) ? 'WHERE s.moderation_status = ?' : '';
    const stmt = whereClause
      ? c.env.DB.prepare(
          `SELECT s.*, u.name AS reviewer_name
           FROM submissions s
           LEFT JOIN users u ON u.id = s.reviewer_user_id
           ${whereClause}
           ORDER BY s.created_at DESC
           LIMIT 100`,
        ).bind(status)
      : c.env.DB.prepare(
          `SELECT s.*, u.name AS reviewer_name
           FROM submissions s
           LEFT JOIN users u ON u.id = s.reviewer_user_id
           ORDER BY CASE s.moderation_status WHEN 'pending' THEN 0 ELSE 1 END, s.created_at DESC
           LIMIT 100`,
        );

    const res = await stmt.all();
    return c.json({ submissions: res.results ?? [], request_id: c.get('requestId') });
  });

  app.post('/api/v1/submissions/:id/moderate', requireRole('planner'), async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const parsed = ModerateSubmissionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid moderation action', request_id: c.get('requestId') } },
        422,
      );
    }

    const sub = await c.env.DB.prepare(`SELECT * FROM submissions WHERE id = ? LIMIT 1`)
      .bind(id)
      .first<{
        id: string;
        event_title: string;
        city: string;
        venue_name: string | null;
        start_date: string | null;
        end_date: string | null;
        category: string;
        organizer_name: string;
        business_email: string;
        business_phone: string | null;
        website_url: string | null;
        sponsorship_package_details: string | null;
        moderation_status: string;
      }>();

    if (!sub) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Submission not found', request_id: c.get('requestId') } }, 404);
    }

    const user = c.get('user')!;
    const nowIso = new Date().toISOString();

    if (parsed.data.action !== 'approve') {
      const nextStatus = parsed.data.action === 'spam' ? 'spam' : 'rejected';
      await c.env.DB.prepare(
        `UPDATE submissions
         SET moderation_status = ?, reviewer_user_id = ?, review_notes = ?, reviewed_at = ?
         WHERE id = ?`,
      )
        .bind(nextStatus, user.id, parsed.data.review_notes ?? null, nowIso, id)
        .run();

      await writeAuditLog(c.env.DB, {
        actorUserId: user.id,
        action: `submission.${nextStatus}`,
        targetType: 'submission',
        targetId: id,
        metadata: { notes: parsed.data.review_notes ?? null },
        requestId: c.get('requestId'),
      });
      return c.json({ ok: true, moderation_status: nextStatus, request_id: c.get('requestId') });
    }

    // Approve & publish into events + organizers + FTS5 + optional sponsorship_opportunity
    const eventId = generateId('evt');
    const clusterId = generateId('clu');
    const stem = sub.event_title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const externalKey = `sub-${sub.city.toLowerCase().replace(/[^a-z0-9]/g, '')}-${eventId.slice(4, 14)}`;
    const startAtUtc = sub.start_date ? new Date(`${sub.start_date}T06:00:00+05:30`).toISOString() : null;
    const endAtUtc = sub.end_date ? new Date(`${sub.end_date}T12:00:00+05:30`).toISOString() : null;
    const primaryUrl = sub.website_url || 'https://airborn.workers.dev/submit';
    const normOrgName = sub.organizer_name
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const retentionExpires = new Date(Date.now() + 365 * 24 * 3_600_000).toISOString();

    const existingOrg = await c.env.DB.prepare(`SELECT id FROM organizers WHERE normalized_name = ? LIMIT 1`)
      .bind(normOrgName)
      .first<{ id: string }>();
    const orgId = existingOrg?.id ?? generateId('org');

    const stmts: D1PreparedStatement[] = [];
    if (!existingOrg) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO organizers (
             id, name, normalized_name, website_url, public_business_email, public_business_phone,
             phone_source_url, phone_permitted_whatsapp, city, credibility_score,
             retention_expires_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 78, ?, ?, ?)`,
        ).bind(
          orgId,
          sub.organizer_name,
          normOrgName,
          sub.website_url,
          sub.business_email,
          sub.business_phone,
          sub.business_phone ? primaryUrl : null,
          sub.city,
          retentionExpires,
          nowIso,
          nowIso,
        ),
      );
    }

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO event_clusters (id, canonical_event_id, match_confidence, duplicate_count, conflict_fields_json, created_at, updated_at)
         VALUES (?, ?, 100, 1, '{}', ?, ?)`,
      ).bind(clusterId, eventId, nowIso, nowIso),
      c.env.DB.prepare(
        `INSERT INTO events (
           id, external_key, cluster_id, title, normalized_stem, description_extract,
           city, venue_name, start_at_utc, end_at_utc, status, is_conflicting,
           primary_url, completeness_ratio, source_count, verification_status,
           last_verified_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 0, ?, ?, 1, 'organizer_submitted', ?, ?, ?)`,
      ).bind(
        eventId,
        externalKey,
        clusterId,
        sub.event_title,
        stem || sub.event_title.toLowerCase(),
        sub.sponsorship_package_details || `Organizer-submitted event in ${sub.city}.`,
        sub.city,
        sub.venue_name,
        startAtUtc,
        endAtUtc,
        primaryUrl,
        startAtUtc ? 0.75 : 0.62,
        nowIso,
        nowIso,
        nowIso,
      ),
      c.env.DB.prepare(
        `INSERT INTO event_categories (event_id, category, is_primary, source_attribution, confidence)
         VALUES (?, ?, 1, ?, 95)`,
      ).bind(eventId, sub.category, primaryUrl),
      c.env.DB.prepare(
        `INSERT INTO event_organizers (event_id, organizer_id, role, source_url)
         VALUES (?, ?, 'primary_organizer', ?)`,
      ).bind(eventId, orgId, primaryUrl),
      c.env.DB.prepare(
        `INSERT INTO event_sources (
           id, event_id, source_registry_id, source_url, retrieval_method, content_hash,
           field_provenance_json, diff_history_json, fetched_at, created_at
         ) VALUES (?, ?, 'src_inbound_submissions', ?, 'submission', ?, ?, '[]', ?, ?)`,
      ).bind(
        generateId('esrc'),
        eventId,
        primaryUrl,
        `sub_${sub.id}`,
        JSON.stringify({
          submission_id: sub.id,
          start_at_utc: startAtUtc ? 'organizer_submission' : 'not_announced_on_source',
          start_time_explicit: 'false',
        }),
        nowIso,
        nowIso,
      ),
      c.env.DB.prepare(
        `INSERT INTO events_fts (event_id, title, description_extract, city, venue_name, categories_text, organizer_names)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        eventId,
        sub.event_title,
        sub.sponsorship_package_details ?? '',
        sub.city,
        sub.venue_name ?? '',
        sub.category,
        sub.organizer_name,
      ),
      c.env.DB.prepare(
        `UPDATE submissions
         SET moderation_status = 'approved', reviewer_user_id = ?, review_notes = ?,
             published_event_id = ?, reviewed_at = ?
         WHERE id = ?`,
      ).bind(user.id, parsed.data.review_notes ?? null, eventId, nowIso, id),
    );

    if (sub.sponsorship_package_details && sub.sponsorship_package_details.trim().length >= 8) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO sponsorship_opportunities (
             id, event_id, opportunity_type, evidence_class, evidence_text,
             source_url, historical_sponsors_json, detected_at, confidence,
             verification_status, verified_by, created_at, updated_at
           ) VALUES (?, ?, 'apparel_partner', 'confirmed_availability', ?, ?, '[]', ?, 92, 'organizer_submitted', ?, ?, ?)`,
        ).bind(
          generateId('opp'),
          eventId,
          sub.sponsorship_package_details.trim().slice(0, 600),
          primaryUrl,
          nowIso,
          user.id,
          nowIso,
          nowIso,
        ),
      );
    }

    await c.env.DB.batch(stmts);
    await writeAuditLog(c.env.DB, {
      actorUserId: user.id,
      action: 'submission.approved_and_published',
      targetType: 'submission',
      targetId: id,
      metadata: { published_event_id: eventId, organizer_id: orgId },
      requestId: c.get('requestId'),
    });
    await recordQuotaUsage(c.env.DB, { d1_writes: stmts.length + 1, workers_requests: 1 });

    return c.json({
      ok: true,
      moderation_status: 'approved',
      published_event_id: eventId,
      request_id: c.get('requestId'),
    });
  });

  // =========================================================================
  // 4. FREE TELEGRAM BOT LINKING, ALERTS & WEBHOOK
  // =========================================================================

  app.get('/api/v1/telegram/status', requireRole('viewer'), async (c) => {
    const user = c.get('user')!;
    const [linkRow, notifRes] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT id, telegram_username, alert_prefs_json, is_active, linked_at, revoked_at, link_code_expires_at
         FROM telegram_links WHERE user_id = ? LIMIT 1`,
      ).bind(user.id),
      c.env.DB.prepare(
        `SELECT id, alert_type, severity, title, body, link_path, channel, read_at, created_at
         FROM notifications
         WHERE user_id IS NULL OR user_id = ?
         ORDER BY created_at DESC
         LIMIT 20`,
      ).bind(user.id),
    ]);

    const link = (linkRow?.results?.[0] as Record<string, unknown> | undefined) ?? null;
    const prefs = link?.alert_prefs_json
      ? JSON.parse(String(link.alert_prefs_json))
      : {
          p1_events: true,
          deadlines: true,
          overdue_pipeline: true,
          forecasts: true,
          weekly_digest: true,
          system_health: true,
        };

    return c.json({
      telegram_enabled: c.env.TELEGRAM_ENABLED === 'true',
      link: link
        ? {
            id: link.id,
            is_active: Number(link.is_active ?? 0) === 1,
            telegram_username: link.telegram_username ?? null,
            linked_at: link.linked_at ?? null,
            link_code_expires_at: link.link_code_expires_at ?? null,
            alert_prefs: prefs,
          }
        : {
            id: null,
            is_active: false,
            telegram_username: null,
            linked_at: null,
            link_code_expires_at: null,
            alert_prefs: prefs,
          },
      notifications: notifRes?.results ?? [],
      request_id: c.get('requestId'),
    });
  });

  app.post('/api/v1/telegram/link-code', requireRole('viewer'), async (c) => {
    const user = c.get('user')!;
    const rawCode = `AIRBORN-${generateSecureToken(4).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)}`;
    const codeHash = await sha256Hex(rawCode);
    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

    await c.env.DB.prepare(
      `INSERT INTO telegram_links (id, user_id, link_code_hash, link_code_expires_at, is_active)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(user_id) DO UPDATE SET
         link_code_hash = excluded.link_code_hash,
         link_code_expires_at = excluded.link_code_expires_at,
         revoked_at = NULL`,
    )
      .bind(generateId('tgl'), user.id, codeHash, expiresAt)
      .run();

    return c.json({
      ok: true,
      link_code: rawCode,
      expires_at_utc: expiresAt,
      instruction: `Send "/start ${rawCode}" to your Airborn Telegram Bot within 15 minutes to link alerts.`,
      request_id: c.get('requestId'),
    });
  });

  app.patch('/api/v1/telegram/prefs', requireRole('viewer'), async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = TelegramAlertPrefsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid alert preferences' } }, 422);
    }
    const user = c.get('user')!;
    await c.env.DB.prepare(
      `INSERT INTO telegram_links (id, user_id, alert_prefs_json, is_active)
       VALUES (?, ?, ?, 0)
       ON CONFLICT(user_id) DO UPDATE SET alert_prefs_json = excluded.alert_prefs_json`,
    )
      .bind(generateId('tgl'), user.id, JSON.stringify(parsed.data))
      .run();

    return c.json({ ok: true, alert_prefs: parsed.data, request_id: c.get('requestId') });
  });

  app.delete('/api/v1/telegram/link', requireRole('viewer'), async (c) => {
    const user = c.get('user')!;
    const nowIso = new Date().toISOString();
    await c.env.DB.prepare(
      `UPDATE telegram_links
       SET is_active = 0, telegram_chat_id = NULL, link_code_hash = NULL, revoked_at = ?
       WHERE user_id = ?`,
    )
      .bind(nowIso, user.id)
      .run();
    return c.json({ ok: true, request_id: c.get('requestId') });
  });

  app.post('/api/v1/telegram/webhook', async (c) => {
    const expectedSecret = c.env.TELEGRAM_WEBHOOK_SECRET;
    const providedSecret = c.req.header('X-Telegram-Bot-Api-Secret-Token') ?? '';
    if (!expectedSecret || !timingSafeEqualStr(providedSecret, expectedSecret)) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid Telegram webhook secret' } }, 401);
    }

    const update = (await c.req.json().catch(() => null)) as {
      message?: { text?: string; chat?: { id?: number | string; username?: string } };
    } | null;
    const text = update?.message?.text?.trim() ?? '';
    const chatId = update?.message?.chat?.id ? String(update.message.chat.id) : null;
    const username = update?.message?.chat?.username ?? null;

    if (!chatId) return c.json({ ok: true, ignored: true });

    const nowIso = new Date().toISOString();
    if (text.toLowerCase().startsWith('/stop')) {
      await c.env.DB.prepare(
        `UPDATE telegram_links SET is_active = 0, telegram_chat_id = NULL, revoked_at = ? WHERE telegram_chat_id = ?`,
      )
        .bind(nowIso, chatId)
        .run();
      return c.json({ ok: true, action: 'unlinked' });
    }

    const startMatch = text.match(/^\/start\s+(AIRBORN-[A-Z0-9]{4,12})/i);
    if (startMatch?.[1]) {
      const codeHash = await sha256Hex(startMatch[1].toUpperCase());
      const linkRow = await c.env.DB.prepare(
        `SELECT id, user_id, link_code_expires_at
         FROM telegram_links
         WHERE link_code_hash = ?
         LIMIT 1`,
      )
        .bind(codeHash)
        .first<{ id: string; user_id: string; link_code_expires_at: string | null }>();

      if (linkRow && (!linkRow.link_code_expires_at || linkRow.link_code_expires_at > nowIso)) {
        await c.env.DB.prepare(
          `UPDATE telegram_links
           SET telegram_chat_id = ?, telegram_username = ?, is_active = 1,
               linked_at = ?, link_code_hash = NULL, link_code_expires_at = NULL, revoked_at = NULL
           WHERE id = ?`,
        )
          .bind(chatId, username, nowIso, linkRow.id)
          .run();
        return c.json({ ok: true, action: 'linked', user_id: linkRow.user_id });
      }
      return c.json({ ok: false, action: 'code_invalid_or_expired' }, 400);
    }

    return c.json({ ok: true, ignored: true });
  });

  app.post('/api/v1/telegram/test', requireRole('planner'), async (c) => {
    const user = c.get('user')!;
    const nowIso = new Date().toISOString();
    const snapshot = await getQuotaSnapshot(c.env.DB);
    if (snapshot.metrics.telegram_sends.state === 'protect_reserve') {
      return c.json(
        { error: { code: 'QUOTA_EXCEEDED', message: 'Daily Telegram send reserve protected (>80%).' } },
        429,
      );
    }

    const link = await c.env.DB.prepare(
      `SELECT telegram_chat_id, is_active FROM telegram_links WHERE user_id = ? LIMIT 1`,
    )
      .bind(user.id)
      .first<{ telegram_chat_id: string | null; is_active: number }>();

    let deliveredVia: 'telegram_api' | 'dashboard_local' = 'dashboard_local';
    if (c.env.TELEGRAM_ENABLED === 'true' && c.env.TELEGRAM_BOT_TOKEN && link?.is_active === 1 && link.telegram_chat_id) {
      const tgRes = await fetch(`https://api.telegram.org/bot${c.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: link.telegram_chat_id,
          text: `AIRBORN Event Intelligence: Test alert verified for ${user.name}.`,
        }),
      });
      if (tgRes.ok) {
        deliveredVia = 'telegram_api';
        await recordQuotaUsage(c.env.DB, { telegram_sends: 1 });
      }
    }

    await c.env.DB.prepare(
      `INSERT INTO notifications (id, user_id, alert_type, severity, title, body, link_path, channel, created_at)
       VALUES (?, ?, 'telegram_test', 'info', ?, ?, '/settings?tab=distributions', ?, ?)`,
    )
      .bind(
        generateId('ntf'),
        user.id,
        'Alert Channel Check Succeeded',
        deliveredVia === 'telegram_api'
          ? 'Delivered live test alert via Telegram Bot API.'
          : 'Recorded local alert check (set TELEGRAM_ENABLED=true & bot token in Cloudflare production to send live Telegram messages).',
        deliveredVia === 'telegram_api' ? 'telegram' : 'dashboard',
        nowIso,
      )
      .run();

    return c.json({ ok: true, delivered_via: deliveredVia, request_id: c.get('requestId') });
  });

  // =========================================================================
  // 5. REVOCABLE & ROTATABLE .ics CALENDAR FEEDS
  // =========================================================================

  app.get('/api/v1/calendar/tokens', requireRole('viewer'), async (c) => {
    const user = c.get('user')!;
    const res = await c.env.DB.prepare(
      `SELECT id, token_preview, filter_prefs_json, last_accessed_at, created_at
       FROM calendar_tokens
       WHERE user_id = ? AND revoked_at IS NULL
       ORDER BY created_at DESC`,
    )
      .bind(user.id)
      .all<Record<string, unknown>>();

    const tokens = (res.results ?? []).map((row) => ({
      id: row.id,
      token_preview: row.token_preview,
      filter_prefs: JSON.parse(String(row.filter_prefs_json || '{}')),
      last_accessed_at: row.last_accessed_at,
      created_at: row.created_at,
    }));

    return c.json({ tokens, request_id: c.get('requestId') });
  });

  app.post('/api/v1/calendar/tokens', requireRole('viewer'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CalendarTokenCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid calendar filter preferences' } }, 422);
    }

    const user = c.get('user')!;
    const rawToken = generateSecureToken(24);
    const tokenHash = await sha256Hex(rawToken);
    const preview = `${rawToken.slice(0, 6)}…${rawToken.slice(-4)}`;
    const id = generateId('cal');
    const nowIso = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO calendar_tokens (id, user_id, token_hash, token_preview, filter_prefs_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, user.id, tokenHash, preview, JSON.stringify(parsed.data.filter_prefs), nowIso)
      .run();

    await writeAuditLog(c.env.DB, {
      actorUserId: user.id,
      action: 'calendar.token_created',
      targetType: 'calendar_token',
      targetId: id,
      metadata: { preview },
      requestId: c.get('requestId'),
    });

    const origin = new URL(c.req.url).origin;
    return c.json(
      {
        ok: true,
        id,
        token_preview: preview,
        feed_path: `/api/v1/calendar/${rawToken}.ics`,
        feed_url: `${origin}/api/v1/calendar/${rawToken}.ics`,
        filter_prefs: parsed.data.filter_prefs,
        request_id: c.get('requestId'),
      },
      201,
    );
  });

  app.delete('/api/v1/calendar/tokens/:id', requireRole('viewer'), async (c) => {
    const id = c.req.param('id');
    const user = c.get('user')!;
    const nowIso = new Date().toISOString();
    const res = await c.env.DB.prepare(
      `UPDATE calendar_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
    )
      .bind(nowIso, id, user.id)
      .run();
    if (!res.meta?.changes) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Calendar token not found' } }, 404);
    }
    return c.json({ ok: true, id, request_id: c.get('requestId') });
  });

  app.get('/api/v1/calendar/:tokenFile', async (c) => {
    const tokenFile = c.req.param('tokenFile');
    const rawToken = tokenFile.endsWith('.ics') ? tokenFile.slice(0, -4) : tokenFile;
    if (!rawToken || rawToken.length < 16) {
      return c.text('Invalid calendar feed token', 401);
    }

    const tokenHash = await sha256Hex(rawToken);
    const tokenRow = await c.env.DB.prepare(
      `SELECT id, user_id, filter_prefs_json
       FROM calendar_tokens
       WHERE token_hash = ? AND revoked_at IS NULL
       LIMIT 1`,
    )
      .bind(tokenHash)
      .first<{ id: string; user_id: string; filter_prefs_json: string }>();

    if (!tokenRow) {
      return c.text('Calendar feed token revoked or not found', 401);
    }

    const nowIso = new Date().toISOString();
    const prefs = JSON.parse(tokenRow.filter_prefs_json || '{}') as {
      interested?: boolean;
      deadlines?: boolean;
      pipeline_actions?: boolean;
    };

    const [eventsRes, pipelineRes] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT id, title, city, venue_name, start_at_utc, end_at_utc, registration_deadline_utc, status, primary_url
         FROM events
         WHERE deleted_at IS NULL AND status IN ('confirmed', 'forecast_inferred') AND start_at_utc IS NOT NULL
         ORDER BY start_at_utc ASC
         LIMIT 60`,
      ),
      c.env.DB.prepare(
        `SELECT p.id, p.stage, p.next_action, p.next_action_due_utc, e.title AS event_title, e.city AS event_city
         FROM pipeline_items p
         JOIN events e ON e.id = p.event_id
         WHERE p.deleted_at IS NULL AND p.next_action_due_utc IS NOT NULL
           AND p.stage NOT IN ('won', 'lost', 'not_now')
         ORDER BY p.next_action_due_utc ASC
         LIMIT 40`,
      ),
      c.env.DB.prepare(`UPDATE calendar_tokens SET last_accessed_at = ? WHERE id = ?`).bind(nowIso, tokenRow.id),
    ]);

    const dtStamp = formatIcsUtcStamp(nowIso);
    const lines: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Airborn Event Intelligence//Maharashtra Sports Slate//EN',
      'CALSCALE:GREGORIAN',
      'X-WR-CALNAME:AIRBORN Event Intelligence',
      'X-WR-TIMEZONE:Asia/Kolkata',
    ];

    if (prefs.interested !== false) {
      for (const ev of (eventsRes?.results ?? []) as Array<Record<string, unknown>>) {
        const startIso = String(ev.start_at_utc);
        const endIso = ev.end_at_utc
          ? String(ev.end_at_utc)
          : new Date(new Date(startIso).getTime() + 4 * 3_600_000).toISOString();
        const isForecast = ev.status === 'forecast_inferred';
        lines.push(
          'BEGIN:VEVENT',
          `UID:airborn-evt-${ev.id}@airborn.local`,
          `DTSTAMP:${dtStamp}`,
          `DTSTART:${formatIcsUtcStamp(startIso)}`,
          `DTEND:${formatIcsUtcStamp(endIso)}`,
          `SUMMARY:${escapeIcsText(`${isForecast ? '[Forecast (inferred)] ' : ''}${ev.title} (${ev.city})`)}`,
          `LOCATION:${escapeIcsText([ev.venue_name, ev.city, 'Maharashtra'].filter(Boolean).join(', '))}`,
          `DESCRIPTION:${escapeIcsText(`Official source: ${ev.primary_url}`)}`,
          'END:VEVENT',
        );
      }
    }

    if (prefs.deadlines !== false) {
      for (const ev of (eventsRes?.results ?? []) as Array<Record<string, unknown>>) {
        if (!ev.registration_deadline_utc) continue;
        const dlIso = String(ev.registration_deadline_utc);
        lines.push(
          'BEGIN:VEVENT',
          `UID:airborn-dl-${ev.id}@airborn.local`,
          `DTSTAMP:${dtStamp}`,
          `DTSTART:${formatIcsUtcStamp(dlIso)}`,
          `DTEND:${formatIcsUtcStamp(new Date(new Date(dlIso).getTime() + 3_600_000).toISOString())}`,
          `SUMMARY:${escapeIcsText(`[Reg Deadline] ${ev.title}`)}`,
          `DESCRIPTION:${escapeIcsText(`Registration deadline for ${ev.title} (${ev.city}). Source: ${ev.primary_url}`)}`,
          'END:VEVENT',
        );
      }
    }

    if (prefs.pipeline_actions !== false) {
      for (const item of (pipelineRes?.results ?? []) as Array<Record<string, unknown>>) {
        const dueIso = String(item.next_action_due_utc);
        lines.push(
          'BEGIN:VEVENT',
          `UID:airborn-pip-${item.id}@airborn.local`,
          `DTSTAMP:${dtStamp}`,
          `DTSTART:${formatIcsUtcStamp(dueIso)}`,
          `DTEND:${formatIcsUtcStamp(new Date(new Date(dueIso).getTime() + 1_800_000).toISOString())}`,
          `SUMMARY:${escapeIcsText(`[Pipeline ${String(item.stage).toUpperCase()}] ${item.next_action || item.event_title}`)}`,
          `DESCRIPTION:${escapeIcsText(`Partnership follow-up for ${item.event_title} (${item.event_city})`)}`,
          'END:VEVENT',
        );
      }
    }

    lines.push('END:VCALENDAR');
    return new Response(`${lines.join('\r\n')}\r\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'inline; filename="airborn-events.ics"',
        'Cache-Control': 'private, max-age=900',
      },
    });
  });

  // =========================================================================
  // 6. RECURRING EVENT SERIES & FORECAST (INFERRED) ENGINE
  // =========================================================================

  app.get('/api/v1/forecasts', requireRole('viewer'), async (c) => {
    const [seriesRes, forecastEventsRes] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT s.*, o.name AS organizer_name
         FROM event_series s
         LEFT JOIN organizers o ON o.id = s.organizer_id
         ORDER BY s.forecast_next_start_utc ASC
         LIMIT 100`,
      ),
      c.env.DB.prepare(
        `SELECT id, series_id, title, city, start_at_utc, status, primary_url
         FROM events
         WHERE deleted_at IS NULL AND status = 'forecast_inferred'
         ORDER BY start_at_utc ASC
         LIMIT 50`,
      ),
    ]);

    const series = ((seriesRes?.results ?? []) as Array<Record<string, unknown>>).map((row) => ({
      ...row,
      edition_history: JSON.parse(String(row.edition_history_json || '[]')),
    }));

    return c.json({
      series,
      forecast_events: forecastEventsRes?.results ?? [],
      request_id: c.get('requestId'),
    });
  });

  app.post('/api/v1/forecasts/refresh', requireRole('planner'), async (c) => {
    const now = new Date();
    const nowIso = now.toISOString();

    // Clean up any stale forecast_inferred rows whose window has already elapsed
    await c.env.DB.prepare(
      `DELETE FROM events WHERE status = 'forecast_inferred' AND start_at_utc IS NOT NULL AND start_at_utc <= ?`,
    )
      .bind(nowIso)
      .run();

    // Group confirmed & completed events by (normalized_stem, city) with known start_at_utc
    const rows = await c.env.DB.prepare(
      `SELECT e.id, e.title, e.normalized_stem, e.city, e.start_at_utc, e.status, e.primary_url,
              (SELECT eo.organizer_id FROM event_organizers eo WHERE eo.event_id = e.id LIMIT 1) AS organizer_id,
              COALESCE((SELECT ec.category FROM event_categories ec WHERE ec.event_id = e.id ORDER BY ec.is_primary DESC LIMIT 1), 'Running') AS primary_category
       FROM events e
       WHERE e.deleted_at IS NULL AND e.status IN ('confirmed', 'completed') AND e.start_at_utc IS NOT NULL
       ORDER BY e.start_at_utc ASC`,
    ).all<{
      id: string;
      title: string;
      normalized_stem: string;
      city: string;
      start_at_utc: string;
      status: string;
      primary_url: string;
      organizer_id: string | null;
      primary_category: string;
    }>();

    const groups = new Map<string, Array<(typeof rows.results)[number]>>();
    for (const r of rows.results ?? []) {
      const key = `${r.normalized_stem}::${r.city.toLowerCase()}`;
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }

    let seriesUpserted = 0;
    let forecastEventsCreated = 0;

    for (const [, editions] of groups) {
      // Deduplicate by calendar year
      const byYear = new Map<number, (typeof editions)[number]>();
      for (const ed of editions) {
        const dt = new Date(ed.start_at_utc);
        if (!Number.isNaN(dt.getTime())) byYear.set(dt.getUTCFullYear(), ed);
      }

      const years = [...byYear.keys()].sort((a, b) => a - b);
      const latestYear = years[years.length - 1];
      if (!latestYear) continue;
      const latestEd = byYear.get(latestYear)!;
      const latestDate = new Date(latestEd.start_at_utc);

      // Forecast only if we have a past edition with no confirmed future edition, OR >= 2 historical editions
      const hasFutureConfirmed = editions.some(
        (ed) => ed.status === 'confirmed' && new Date(ed.start_at_utc).getTime() > now.getTime(),
      );
      if (hasFutureConfirmed && years.length < 2) continue;

      const typicalMonth = latestDate.getUTCMonth() + 1;
      const typicalDay = Math.min(28, Math.max(1, latestDate.getUTCDate()));
      let nextYear = hasFutureConfirmed ? latestYear + 1 : Math.max(now.getUTCFullYear(), latestYear + 1);
      let forecastDateIso = new Date(
        `${nextYear}-${String(typicalMonth).padStart(2, '0')}-${String(typicalDay).padStart(2, '0')}T06:00:00+05:30`,
      ).toISOString();
      if (new Date(forecastDateIso).getTime() <= now.getTime()) {
        nextYear = now.getUTCFullYear() + 1;
        forecastDateIso = new Date(
          `${nextYear}-${String(typicalMonth).padStart(2, '0')}-${String(typicalDay).padStart(2, '0')}T06:00:00+05:30`,
        ).toISOString();
      }
      const forecastRegOpenIso = new Date(new Date(forecastDateIso).getTime() - 90 * 24 * 3_600_000).toISOString();
      const confidence = years.length >= 3 ? 'high' : years.length === 2 ? 'medium' : 'low';
      const editionHistory = years.map((yr) => ({
        year: yr,
        start_date: byYear.get(yr)!.start_at_utc.slice(0, 10),
        status: byYear.get(yr)!.status,
      }));

      const seriesId = `ser_${(await sha256Hex(`${latestEd.normalized_stem}:${latestEd.city}`)).slice(0, 16)}`;
      await c.env.DB.prepare(
        `INSERT INTO event_series (
           id, organizer_id, series_name, normalized_stem, city, typical_month,
           edition_count, edition_history_json, typical_reg_lead_days,
           forecast_next_start_utc, forecast_reg_open_utc, forecast_confidence,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 90, ?, ?, ?, ?, ?)
         ON CONFLICT(normalized_stem, city) DO UPDATE SET
           edition_count = excluded.edition_count,
           edition_history_json = excluded.edition_history_json,
           forecast_next_start_utc = excluded.forecast_next_start_utc,
           forecast_reg_open_utc = excluded.forecast_reg_open_utc,
           forecast_confidence = excluded.forecast_confidence,
           updated_at = excluded.updated_at`,
      )
        .bind(
          seriesId,
          latestEd.organizer_id,
          latestEd.title.replace(/\b20\d{2}\b/g, '').trim() || latestEd.title,
          latestEd.normalized_stem,
          latestEd.city,
          typicalMonth,
          years.length,
          JSON.stringify(editionHistory),
          forecastDateIso,
          forecastRegOpenIso,
          confidence,
          nowIso,
          nowIso,
        )
        .run();
      seriesUpserted++;

      // Create an explicit status='forecast_inferred' event ONLY if no confirmed upcoming edition exists yet
      if (!hasFutureConfirmed) {
        const fcKey = `forecast-${latestEd.normalized_stem.replace(/\s+/g, '-').slice(0, 40)}-${nextYear}`;
        const existingFc = await c.env.DB.prepare(`SELECT id FROM events WHERE external_key = ? LIMIT 1`)
          .bind(fcKey)
          .first<{ id: string }>();
        if (!existingFc) {
          const fcEventId = generateId('evt');
          const fcTitle = `${latestEd.title.replace(/\b20\d{2}\b/g, '').trim()} ${nextYear}`;
          await c.env.DB.batch([
            c.env.DB.prepare(
              `INSERT INTO events (
                 id, external_key, series_id, title, normalized_stem, description_extract,
                 city, start_at_utc, status, is_conflicting, primary_url,
                 completeness_ratio, source_count, verification_status, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'forecast_inferred', 0, ?, 0.45, 1, 'needs_verification', ?, ?)`,
            ).bind(
              fcEventId,
              fcKey,
              seriesId,
              fcTitle,
              latestEd.normalized_stem,
              `Forecast (inferred, ${confidence} confidence) based on ${years.length} historical edition(s). Official ${nextYear} dates are not yet announced.`,
              latestEd.city,
              forecastDateIso,
              latestEd.primary_url,
              nowIso,
              nowIso,
            ),
            c.env.DB.prepare(
              `INSERT INTO event_categories (event_id, category, is_primary, source_attribution, confidence)
               VALUES (?, ?, 1, ?, 80)`,
            ).bind(fcEventId, latestEd.primary_category, latestEd.primary_url),
            c.env.DB.prepare(
              `INSERT INTO events_fts (event_id, title, description_extract, city, venue_name, categories_text, organizer_names)
               VALUES (?, ?, ?, ?, '', ?, '')`,
            ).bind(fcEventId, fcTitle, `Forecast inferred ${nextYear}`, latestEd.city, latestEd.primary_category),
          ]);
          forecastEventsCreated++;
        }
      }
    }

    await writeAuditLog(c.env.DB, {
      actorUserId: c.get('user')!.id,
      action: 'forecasts.refreshed',
      targetType: 'event_series',
      metadata: { series_upserted: seriesUpserted, forecast_events_created: forecastEventsCreated },
      requestId: c.get('requestId'),
    });

    return c.json({
      ok: true,
      series_upserted: seriesUpserted,
      forecast_events_created: forecastEventsCreated,
      request_id: c.get('requestId'),
    });
  });
}
