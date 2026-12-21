import { AssistantQuerySchema, OPPORTUNITY_TYPES, type EvidenceClass, type PriorityBand } from '@airborn/shared';
import type { Hono } from 'hono';
import { requireRole } from '../auth/session';
import { canConsumeNeurons, getQuotaSnapshot, recordQuotaUsage } from '../governor/quota';
import type { AppContext } from '../types';

export interface HydratedOrganizerLike {
  organizer_id?: string;
  name?: string;
  credibility_score?: number | null;
  public_business_email?: string | null;
  public_business_phone?: string | null;
  phone_permitted_whatsapp?: number;
  [key: string]: unknown;
}

export interface HydratedOpportunityLike {
  id?: string;
  opportunity_type?: string;
  evidence_class?: EvidenceClass;
  evidence_text?: string;
  source_url?: string;
  historical_sponsors_json?: string;
  confidence?: number;
  verification_status?: string;
  [key: string]: unknown;
}

export interface HydratedScoredEventLike {
  id: string;
  title: string;
  description_extract: string | null;
  city: string;
  venue_name: string | null;
  start_at_utc: string | null;
  end_at_utc: string | null;
  registration_deadline_utc: string | null;
  status: string;
  is_conflicting: boolean;
  primary_url: string;
  verification_status: string;
  categories: string[];
  organizer: HydratedOrganizerLike | null;
  opportunities: HydratedOpportunityLike[];
  score: {
    relevance_score: number;
    sponsorship_score: number;
    quality_score: number;
    overall_score: number;
    confidence_score: number;
    priority_band: PriorityBand;
    needs_verification: boolean;
  };
}

export interface AssistantDeps {
  loadDynamicConfig: (db: D1Database) => Promise<{
    cities: string[];
    categories: string[];
  }>;
  hydrateAndScoreEvents: (
    db: D1Database,
    opts: { cityFilter?: string | null; eventId?: string | null; eventIds?: string[] | null; limit?: number },
  ) => Promise<{
    events: HydratedScoredEventLike[];
    rowsRead: number;
    rowsWritten: number;
  }>;
}

export interface ParsedAssistantIntent {
  cities: string[];
  categories: string[];
  priority_bands: PriorityBand[];
  opportunity_types: string[];
  confirmed_evidence_only: boolean;
  contactable_only: boolean;
  wants_forecasts: boolean;
  wants_completed: boolean;
  wants_pipeline: boolean;
  fts_tokens: string[];
}

export interface AssistantCitation {
  citation_id: string; // C1, C2, ...
  event_id: string;
  event_title: string;
  city: string;
  event_status: string;
  verification_status: string;
  source_url: string;
  evidence_class: EvidenceClass | 'event_listing';
  opportunity_type: string | null;
  snippet: string;
}

const STOPWORDS = new Set([
  'a', 'active', 'an', 'and', 'are', 'about', 'all', 'any', 'at', 'available', 'best', 'business', 'by',
  'can', 'check', 'coming', 'confirmed', 'contact', 'contactable', 'contacts', 'date', 'dates', 'details',
  'direct', 'do', 'does', 'edition', 'editions', 'email', 'emails', 'event', 'events', 'evidence', 'find',
  'fit', 'for', 'from', 'give', 'good', 'has', 'have', 'high', 'historical', 'how', 'in', 'inferred', 'into',
  'is', 'it', 'list', 'me', 'month', 'most', 'next', 'of', 'official', 'on', 'open', 'opportunity',
  'opportunities', 'or', 'organizer', 'organizers', 'our', 'outdoor', 'package', 'packages', 'partner',
  'partnership', 'partnerships', 'phone', 'pipeline', 'priority', 'public', 'race', 'races', 'recommend',
  'recommended', 'recurring', 'run', 'runs', 'show', 'signal', 'signals', 'slate', 'some', 'sponsor',
  'sponsorship', 'sponsorships', 'sports', 'status', 'strongest', 'summarize', 'summary', 'tell', 'that',
  'the', 'their', 'there', 'these', 'tier', 'tiers', 'to', 'top', 'upcoming', 'us', 'verified', 'what',
  'when', 'where', 'which', 'who', 'window', 'windows', 'with', 'worth', 'whatsapp', 'year', 'forecast',
  'forecasts', 'past', 'completed', 'apparel', 'merchandise', 'jersey', 'kit', 'finisher',
]);

const CATEGORY_SYNONYMS: Record<string, string[]> = {
  'trail running': ['trail', 'skyrun', 'ultra', 'ghat', 'mountain'],
  'functional fitness': ['hyrox', 'functional', 'crossfit', 'throwdown', 'hybrid'],
  cycling: ['cycling', 'cyclothon', 'brevet', 'audax', 'bike', 'gravel'],
  endurance: ['triathlon', 'duathlon', 'endurance', 'ironman', 'obstacle'],
  running: ['marathon', 'half marathon', '10k', '21k', '42k', 'running', 'road run'],
  fitness: ['fitness', 'bootcamp', 'gym', 'wellness'],
  community: ['community', 'walkathon', 'plogging', 'club'],
};

const OPPORTUNITY_SYNONYMS: Array<[string, RegExp]> = [
  ['apparel_partner', /\b(apparel|jersey|t-?shirt|tee|clothing|gear)\b/i],
  ['merchandise_partner', /\b(merchandise|merch|finisher\s+kit|goodie)\b/i],
  ['volunteer_apparel', /\b(volunteer|crew\s+kit|pacer)\b/i],
  ['title_sponsor', /\b(title\s+sponsor|presenting\s+sponsor)\b/i],
  ['associate_sponsor', /\b(associate\s+sponsor|powered\s+by|co-?sponsor)\b/i],
  ['expo_stall', /\b(expo|stall|booth|bib\s+distribution)\b/i],
  ['product_sampling', /\b(sampling|sample|hydration)\b/i],
  ['brand_activation', /\b(activation|experience\s+zone)\b/i],
  ['community_partner', /\b(community\s+partner|club\s+partner)\b/i],
  ['fitness_partner', /\b(fitness\s+partner|warm-?up)\b/i],
];

function formatIstShortDate(utcIso: string | null | undefined): string {
  if (!utcIso) return 'Date not announced (TBC)';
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

export function parseQuestionIntent(
  question: string,
  configuredCities: string[],
  configuredCategories: string[],
  explicitCity?: string,
  explicitCategory?: string,
): ParsedAssistantIntent {
  const lower = question.toLowerCase();

  const cities: string[] = [];
  if (explicitCity && explicitCity.trim()) {
    cities.push(explicitCity.trim());
  } else {
    for (const c of configuredCities) {
      if (lower.includes(c.toLowerCase())) cities.push(c);
    }
  }

  const categories: string[] = [];
  if (explicitCategory && explicitCategory.trim()) {
    categories.push(explicitCategory.trim());
  } else {
    for (const cat of configuredCategories) {
      const catLower = cat.toLowerCase();
      const syns = CATEGORY_SYNONYMS[catLower] ?? [catLower];
      if (lower.includes(catLower) || syns.some((kw) => new RegExp(`\\b${kw}\\b`, 'i').test(lower))) {
        categories.push(cat);
      }
    }
  }
  // If specifically asking about "trail", don't dilute with generic "Running" unless "marathon" was also mentioned
  if (categories.includes('Trail running') && categories.includes('Running') && !/\bmarathon\b/i.test(lower)) {
    const idx = categories.indexOf('Running');
    if (idx >= 0) categories.splice(idx, 1);
  }

  const priorityBands: PriorityBand[] = [];
  if (/\bp1\b|top\s+priority|highest\s+priority/i.test(lower)) priorityBands.push('P1');
  if (/\bp2\b/i.test(lower)) priorityBands.push('P2');
  if (/\bp3\b/i.test(lower)) priorityBands.push('P3');
  if (/\bp4\b/i.test(lower)) priorityBands.push('P4');

  const opportunityTypes: string[] = [];
  for (const [oppType, regex] of OPPORTUNITY_SYNONYMS) {
    if (OPPORTUNITY_TYPES.includes(oppType as (typeof OPPORTUNITY_TYPES)[number]) && regex.test(lower)) {
      opportunityTypes.push(oppType);
    }
  }

  const confirmedEvidenceOnly = /\b(confirmed\s+(?:availability|sponsorship|opportunity|partner)|open\s+sponsorship|verified\s+sponsorship)\b/i.test(
    lower,
  );
  const contactableOnly = /\b(email|phone|whatsapp|contactable|direct\s+contact|reach\s+out)\b/i.test(lower);
  const wantsForecasts = /\b(forecast|forecasts|inferred|recurring|series|unannounced|predicted)\b/i.test(lower);
  const wantsCompleted = /\b(past|completed|2026|2023|historical\s+edition|archived|previous\s+edition)\b/i.test(lower);
  const wantsPipeline = /\b(pipeline|kanban|outreach|in\s+talks|proposal|contacted|overdue)\b/i.test(lower);

  const cityTokens = new Set(configuredCities.flatMap((c) => c.toLowerCase().split(/\s+/)));
  const categoryTokens = new Set(
    Object.values(CATEGORY_SYNONYMS)
      .flat()
      .flatMap((s) => s.split(/\s+/)),
  );

  const rawWords = lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^(202\d|p[1-4])$/.test(w));

  const ftsTokens: string[] = [];
  for (const w of rawWords) {
    if (STOPWORDS.has(w) || cityTokens.has(w) || categoryTokens.has(w)) continue;
    if (!ftsTokens.includes(w)) ftsTokens.push(w);
    if (ftsTokens.length >= 5) break;
  }

  return {
    cities,
    categories,
    priority_bands: priorityBands,
    opportunity_types: opportunityTypes,
    confirmed_evidence_only: confirmedEvidenceOnly,
    contactable_only: contactableOnly,
    wants_forecasts: wantsForecasts,
    wants_completed: wantsCompleted,
    wants_pipeline: wantsPipeline,
    fts_tokens: ftsTokens,
  };
}

function buildDeterministicGroundedAnswer(params: {
  question: string;
  intent: ParsedAssistantIntent;
  matchedEvents: HydratedScoredEventLike[];
  citations: AssistantCitation[];
  pipelineSummary: Array<{
    id: string;
    stage: string;
    event_title: string;
    event_city: string;
    next_action: string | null;
    next_action_due_utc: string | null;
  }>;
}): { headline: string; summary_points: string[]; caveats: string[] } {
  const { intent, matchedEvents, citations, pipelineSummary } = params;
  const citeByEvent = new Map<string, string[]>();
  for (const c of citations) {
    const arr = citeByEvent.get(c.event_id) ?? [];
    arr.push(`[${c.citation_id}]`);
    citeByEvent.set(c.event_id, arr);
  }

  if (intent.wants_pipeline && pipelineSummary.length > 0) {
    const points = pipelineSummary.slice(0, 6).map((p) => {
      const cites = (citeByEvent.get(p.id) ?? []).join('');
      const due = p.next_action_due_utc ? ` (due ${formatIstShortDate(p.next_action_due_utc)})` : '';
      return `${p.event_title} (${p.event_city}) — Stage: ${p.stage.replace(/_/g, ' ').toUpperCase()}${
        p.next_action ? ` · Next: ${p.next_action}${due}` : ''
      } ${cites}`.trim();
    });
    return {
      headline: `Found ${pipelineSummary.length} tracked sponsorship pipeline card(s) alongside ${matchedEvents.length} matching slate event(s).`,
      summary_points: points,
      caveats: ['All facts and dates reflect sourced D1 records only; outreach is human-reviewed and never automated.'],
    };
  }

  if (matchedEvents.length === 0) {
    const scopeParts = [
      intent.cities.length ? `city=${intent.cities.join('/')}` : null,
      intent.categories.length ? `category=${intent.categories.join('/')}` : null,
      intent.opportunity_types.length ? `opportunity=${intent.opportunity_types.join('/')}` : null,
      intent.fts_tokens.length ? `keywords="${intent.fts_tokens.join(' ')}"` : null,
    ].filter(Boolean);

    return {
      headline: 'No verified events in D1 matched every constraint in this query.',
      summary_points: [
        `Checked active D1 index${scopeParts.length ? ` (${scopeParts.join(', ')})` : ''}.`,
        'Try broadening city/discipline filters, enabling "Include past completed editions" if looking for 2026 history, or indexing a new official race URL under Data sources.',
      ],
      caveats: [
        'Zero-hallucination rule: Airborn Assistant never guesses unindexed events, dates, attendance, or sponsorship packages.',
      ],
    };
  }

  const scopeLabel = [
    intent.cities.length ? intent.cities.join(', ') : 'Maharashtra slate',
    intent.categories.length ? intent.categories.join(' / ') : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const headline = `Found ${matchedEvents.length} cited event(s) for ${scopeLabel}, ranked by Overall Fit (0.6×R + 0.4×S).`;

  const summaryPoints = matchedEvents.map((ev) => {
    const cites = (citeByEvent.get(ev.id) ?? ['[C1]']).join(' ');
    const activeOpps = ev.opportunities.filter((o) => o.verification_status !== 'rejected');
    const topOpp = activeOpps[0];
    const oppNote = topOpp
      ? `${String(topOpp.opportunity_type ?? 'partnership').replace(/_/g, ' ')} (${String(topOpp.evidence_class ?? 'no_information').replace(/_/g, ' ')})`
      : 'no published sponsorship tier on source (no_information)';
    const contactNote = ev.organizer?.public_business_email
      ? `contact: ${ev.organizer.public_business_email}`
      : ev.organizer?.public_business_phone
        ? 'business phone on file'
        : 'no public business email published yet';
    const statusTag =
      ev.status === 'forecast_inferred'
        ? ' [Forecast (inferred)]'
        : ev.status === 'completed'
          ? ' [Completed past edition]'
          : '';

    return `${ev.title}${statusTag} (${ev.city} · ${formatIstShortDate(ev.start_at_utc)}) — ${ev.score.priority_band} (${ev.score.overall_score.toFixed(1)} overall, ${ev.score.confidence_score.toFixed(0)}% confidence) · ${oppNote} · ${contactNote} ${cites}`;
  });

  const caveats: string[] = [];
  if (matchedEvents.some((e) => !e.start_at_utc)) {
    caveats.push(
      'Events showing "Date not announced (TBC)" do not yet publish a complete Day + Month + 4-digit Year on their official page.',
    );
  }
  if (matchedEvents.some((e) => e.status === 'forecast_inferred')) {
    caveats.push(
      'Items tagged [Forecast (inferred)] are historical cadence projections, not confirmed organizer announcements.',
    );
  }
  if (matchedEvents.some((e) => e.opportunities.filter((o) => o.verification_status !== 'rejected').length === 0)) {
    caveats.push(
      'Where no explicit partner callout or historical sponsor exists on the source page, sponsorship evidence remains strictly "no_information".',
    );
  }

  return { headline, summary_points: summaryPoints, caveats };
}

export function registerPhase5Routes(app: Hono<AppContext>, deps: AssistantDeps): void {
  // 1. Capabilities, Active Tier & Live Starter Prompts
  app.get('/api/v1/assistant/status', requireRole('viewer'), async (c) => {
    const [config, quota] = await Promise.all([
      deps.loadDynamicConfig(c.env.DB),
      getQuotaSnapshot(c.env.DB),
    ]);

    const vectorizeReady = c.env.VECTORIZE_ENABLED === 'true' && Boolean(c.env.VECTORIZE) && Boolean(c.env.AI);
    const aiReady = c.env.AI_ENABLED === 'true' && Boolean(c.env.AI);
    const neuronsAllowed = canConsumeNeurons(quota, 120);

    let activeTier: 'tier_1_fts5' | 'tier_2_vectorize' | 'tier_3_workers_ai' = 'tier_1_fts5';
    if (aiReady && neuronsAllowed) {
      activeTier = 'tier_3_workers_ai';
    } else if (vectorizeReady && canConsumeNeurons(quota, 25)) {
      activeTier = 'tier_2_vectorize';
    }

    const citiesLabel = config.cities.slice(0, 3).join(', ');
    return c.json({
      active_tier: activeTier,
      tiers: {
        tier_1_fts5: { enabled: true, cost: '₹0 (0 Neurons)' },
        tier_2_vectorize: { enabled: vectorizeReady, flag: c.env.VECTORIZE_ENABLED === 'true' },
        tier_3_workers_ai: { enabled: aiReady && neuronsAllowed, flag: c.env.AI_ENABLED === 'true' },
      },
      neurons_quota: quota.metrics.neurons,
      starter_prompts: [
        `Which upcoming P1 and P2 events across ${citiesLabel} have the strongest sponsorship fit?`,
        'Show upcoming trail and ultra runs in Nashik and Pune with verified official 2027 dates',
        'Which events have confirmed apparel, merchandise, or historical sponsorship evidence?',
        'Which organizers have a direct public business email or WhatsApp contact?',
        'Show recurring Forecast (inferred) windows and our active sponsorship pipeline status',
      ],
      configured_cities: config.cities,
      configured_categories: config.categories,
      request_id: c.get('requestId'),
    });
  });

  // 2. Cited Research Query Endpoint (Tier 1 FTS5 + Optional Tier 2 Vectorize + Optional Tier 3 Workers AI)
  app.post('/api/v1/assistant/query', requireRole('viewer'), async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = AssistantQuerySchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Enter a research question (3–600 characters).',
            details: parsed.error.issues,
            request_id: c.get('requestId'),
          },
        },
        422,
      );
    }

    const input = parsed.data;
    const [config, quota] = await Promise.all([
      deps.loadDynamicConfig(c.env.DB),
      getQuotaSnapshot(c.env.DB),
    ]);

    const intent = parseQuestionIntent(
      input.question,
      config.cities,
      config.categories,
      input.city,
      input.category,
    );

    const includeCompleted = input.include_completed || intent.wants_completed;
    const includeForecasts = input.include_forecasts || intent.wants_forecasts;

    let rowsRead = 0;
    let neuronsUsed = 0;
    let tierUsed: 'tier_1_fts5' | 'tier_2_vectorize' | 'tier_3_workers_ai' = 'tier_1_fts5';
    let fallbackReason: string | null = null;

    // Step A: Candidate ID retrieval via D1 FTS5 (when specific lexical tokens exist) + SQL filter
    const ftsMatchedIds: string[] = [];
    if (intent.fts_tokens.length > 0) {
      // Safe FTS5 prefix OR query: "tok1"* OR "tok2"*
      const ftsExpr = intent.fts_tokens.map((t) => `"${t}"*`).join(' OR ');
      const ftsRes = await c.env.DB.prepare(
        `SELECT event_id FROM events_fts WHERE events_fts MATCH ? ORDER BY rank LIMIT 25`,
      )
        .bind(ftsExpr)
        .all<{ event_id: string }>();
      rowsRead += ftsRes.meta?.rows_read ?? 0;
      for (const r of ftsRes.results ?? []) {
        if (r.event_id && !ftsMatchedIds.includes(r.event_id)) ftsMatchedIds.push(r.event_id);
      }
    }

    // Step B: Optional Tier 2 Vectorize semantic recall (gracefully skipped when disabled or quota-protected)
    if (c.env.VECTORIZE_ENABLED === 'true') {
      if (!c.env.VECTORIZE || !c.env.AI) {
        fallbackReason = 'vectorize_binding_unavailable_fell_back_to_tier_1_fts5';
      } else if (!canConsumeNeurons(quota, 25)) {
        fallbackReason = 'neurons_reserve_protected_above_80pct_fell_back_to_tier_1_fts5';
      } else {
        try {
          const embOut = (await c.env.AI.run('@cf/baai/bge-small-en-v1.5', {
            text: [input.question],
          })) as { data?: number[][] };
          neuronsUsed += 15;
          const vec = embOut?.data?.[0];
          if (vec && vec.length > 0) {
            const vecMatches = await c.env.VECTORIZE.query(vec, { topK: 10 });
            for (const m of vecMatches.matches ?? []) {
              if (m.id && !ftsMatchedIds.includes(m.id)) ftsMatchedIds.push(m.id);
            }
            tierUsed = 'tier_2_vectorize';
          }
        } catch {
          fallbackReason = 'vectorize_runtime_error_fell_back_to_tier_1_fts5';
        }
      }
    }

    // Step C: Hydrate & score bounded candidate set
    const allowedStatuses: string[] = ['confirmed'];
    if (includeForecasts) allowedStatuses.push('forecast_inferred');
    if (includeCompleted) allowedStatuses.push('completed');

    let candidateIds: string[] = ftsMatchedIds;
    if (candidateIds.length === 0 && intent.fts_tokens.length === 0) {
      const statusPlaceholders = allowedStatuses.map(() => '?').join(', ');
      const whereParts = [`deleted_at IS NULL`, `status IN (${statusPlaceholders})`];
      const binds: unknown[] = [...allowedStatuses];
      if (intent.cities.length > 0) {
        whereParts.push(`city IN (${intent.cities.map(() => '?').join(', ')})`);
        binds.push(...intent.cities);
      }
      binds.push(40);
      const baseRes = await c.env.DB.prepare(
        `SELECT id FROM events WHERE ${whereParts.join(' AND ')} ORDER BY start_at_utc IS NULL ASC, start_at_utc ASC LIMIT ?`,
      )
        .bind(...binds)
        .all<{ id: string }>();
      rowsRead += baseRes.meta?.rows_read ?? 0;
      candidateIds = (baseRes.results ?? []).map((r) => r.id);
    }

    const hydrated =
      candidateIds.length > 0
        ? await deps.hydrateAndScoreEvents(c.env.DB, { eventIds: candidateIds.slice(0, 40) })
        : { events: [], rowsRead: 0, rowsWritten: 0 };
    rowsRead += hydrated.rowsRead;

    // Step D: Apply structured intent filters & deterministic ranking
    let filtered = hydrated.events.filter((ev) => allowedStatuses.includes(ev.status));
    if (intent.wants_forecasts && !intent.wants_completed && filtered.some((e) => e.status === 'forecast_inferred')) {
      // If the user explicitly asked for forecasts (and not general events), prioritize forecast items first
      filtered = [...filtered].sort((a, b) =>
        a.status === 'forecast_inferred' && b.status !== 'forecast_inferred' ? -1 : 0,
      );
    }
    if (intent.cities.length > 0) {
      const citySet = new Set(intent.cities.map((ct) => ct.toLowerCase()));
      filtered = filtered.filter((ev) => citySet.has(ev.city.toLowerCase()));
    }
    if (intent.categories.length > 0) {
      const catSet = new Set(intent.categories.map((cat) => cat.toLowerCase()));
      filtered = filtered.filter((ev) => ev.categories.some((cName) => catSet.has(cName.toLowerCase())));
    }
    if (intent.priority_bands.length > 0) {
      const bandSet = new Set(intent.priority_bands);
      filtered = filtered.filter((ev) => bandSet.has(ev.score.priority_band));
    }
    if (intent.opportunity_types.length > 0) {
      const oppSet = new Set(intent.opportunity_types);
      filtered = filtered.filter((ev) =>
        ev.opportunities.some(
          (o) => o.verification_status !== 'rejected' && Boolean(o.opportunity_type && oppSet.has(o.opportunity_type)),
        ),
      );
    }
    if (intent.confirmed_evidence_only) {
      filtered = filtered.filter((ev) =>
        ev.opportunities.some(
          (o) => o.verification_status !== 'rejected' && o.evidence_class === 'confirmed_availability',
        ),
      );
    }
    if (intent.contactable_only) {
      filtered = filtered.filter((ev) =>
        Boolean(ev.organizer?.public_business_email || ev.organizer?.public_business_phone),
      );
    }

    // Sort by Overall Fit descending (keeping explicit forecast queries prioritizing forecasts)
    const ftsRankMap = new Map(ftsMatchedIds.map((id, idx) => [id, idx]));
    filtered.sort((a, b) => {
      if (intent.wants_forecasts) {
        if (a.status === 'forecast_inferred' && b.status !== 'forecast_inferred') return -1;
        if (b.status === 'forecast_inferred' && a.status !== 'forecast_inferred') return 1;
      }
      const ftsA = ftsRankMap.has(a.id) ? 1 : 0;
      const ftsB = ftsRankMap.has(b.id) ? 1 : 0;
      if (ftsA !== ftsB) return ftsB - ftsA;
      return b.score.overall_score - a.score.overall_score;
    });

    const topEvents = filtered.slice(0, input.max_results);

    // Optional Pipeline Snapshot if user asked about pipeline
    let pipelineMatches: Array<{
      id: string;
      event_id: string;
      stage: string;
      event_title: string;
      event_city: string;
      next_action: string | null;
      next_action_due_utc: string | null;
      primary_url: string;
    }> = [];
    if (intent.wants_pipeline) {
      const pipRes = await c.env.DB.prepare(
        `SELECT p.id, p.event_id, p.stage, p.next_action, p.next_action_due_utc,
                e.title AS event_title, e.city AS event_city, e.primary_url
         FROM pipeline_items p
         JOIN events e ON e.id = p.event_id
         WHERE p.deleted_at IS NULL AND e.deleted_at IS NULL
         ORDER BY p.updated_at DESC
         LIMIT 10`,
      ).all<(typeof pipelineMatches)[number]>();
      rowsRead += pipRes.meta?.rows_read ?? 0;
      pipelineMatches = pipRes.results ?? [];
    }

    // Step E: Build verifiable citations [C1..Cn] for every returned event & evidence record
    const citations: AssistantCitation[] = [];
    let citeCounter = 1;

    for (const ev of topEvents) {
      const activeOpps = ev.opportunities.filter((o) => o.verification_status !== 'rejected');
      if (activeOpps.length > 0) {
        const topOpp = activeOpps[0]!;
        citations.push({
          citation_id: `C${citeCounter++}`,
          event_id: ev.id,
          event_title: ev.title,
          city: ev.city,
          event_status: ev.status,
          verification_status: ev.verification_status,
          source_url: String(topOpp.source_url || ev.primary_url),
          evidence_class: (topOpp.evidence_class ?? 'no_information') as EvidenceClass,
          opportunity_type: topOpp.opportunity_type ? String(topOpp.opportunity_type) : null,
          snippet: String(topOpp.evidence_text ?? ''),
        });
      } else {
        citations.push({
          citation_id: `C${citeCounter++}`,
          event_id: ev.id,
          event_title: ev.title,
          city: ev.city,
          event_status: ev.status,
          verification_status: ev.verification_status,
          source_url: ev.primary_url,
          evidence_class: 'event_listing',
          opportunity_type: null,
          snippet:
            ev.description_extract?.slice(0, 220) ||
            `${ev.title} (${ev.city}) indexed from official page; no explicit sponsorship package text published yet.`,
        });
      }
    }

    // Step F: Deterministic Grounded Answer (Tier 1 baseline)
    const deterministicAnswer = buildDeterministicGroundedAnswer({
      question: input.question,
      intent,
      matchedEvents: topEvents,
      citations,
      pipelineSummary: pipelineMatches,
    });

    let aiNarrative: string | null = null;

    // Step G: Optional Tier 3 Workers AI Cited Synthesis (strictly grounded, auto-degrades to Tier 1)
    if (c.env.AI_ENABLED === 'true') {
      if (!c.env.AI) {
        fallbackReason = fallbackReason ?? 'workers_ai_binding_unavailable_fell_back_to_tier_1_fts5';
      } else if (!canConsumeNeurons(quota, 120)) {
        fallbackReason = 'neurons_reserve_protected_above_80pct_fell_back_to_tier_1_fts5';
      } else if (citations.length > 0) {
        try {
          const contextLines = citations
            .map(
              (cit) =>
                `[${cit.citation_id}] ${cit.event_title} (${cit.city}, status=${cit.event_status}, evidence=${cit.evidence_class}): ${cit.snippet} (Source: ${cit.source_url})`,
            )
            .join('\n');
          const aiOut = (await c.env.AI.run('@cf/meta/llama-3.1-8b-instruct-fast', {
            temperature: 0.1,
            max_tokens: 280,
            messages: [
              {
                role: 'system',
                content:
                  'You are the Airborn Event Intelligence Research Assistant. Answer ONLY using the provided [C1]..[Cn] citations. Cite [C1], [C2], etc. inline on every claim. NEVER invent event dates, runner counts, or sponsorship prices.',
              },
              {
                role: 'user',
                content: `Question: ${input.question}\n\nVerified Evidence:\n${contextLines}`,
              },
            ],
          })) as { response?: string };
          neuronsUsed += 100;
          if (aiOut?.response && aiOut.response.trim().length > 10) {
            aiNarrative = aiOut.response.trim();
            tierUsed = 'tier_3_workers_ai';
          }
        } catch {
          fallbackReason = 'workers_ai_runtime_error_fell_back_to_tier_1_fts5';
        }
      }
    }

    await recordQuotaUsage(c.env.DB, {
      d1_reads: Math.max(1, rowsRead),
      workers_requests: 1,
      ...(neuronsUsed > 0 ? { neurons: neuronsUsed } : {}),
    });

    return c.json({
      ok: true,
      tier_used: tierUsed,
      fallback_reason: fallbackReason,
      parsed_intent: intent,
      answer: {
        ...deterministicAnswer,
        ai_narrative: aiNarrative,
      },
      citations,
      matched_events: topEvents.map((ev) => ({
        id: ev.id,
        title: ev.title,
        city: ev.city,
        venue_name: ev.venue_name,
        start_at_utc: ev.start_at_utc,
        status: ev.status,
        verification_status: ev.verification_status,
        primary_url: ev.primary_url,
        categories: ev.categories,
        organizer_name: ev.organizer?.name ? String(ev.organizer.name) : null,
        organizer_email: ev.organizer?.public_business_email ? String(ev.organizer.public_business_email) : null,
        organizer_whatsapp:
          ev.organizer?.phone_permitted_whatsapp === 1 && ev.organizer.public_business_phone
            ? String(ev.organizer.public_business_phone)
            : null,
        overall_score: ev.score.overall_score,
        relevance_score: ev.score.relevance_score,
        sponsorship_score: ev.score.sponsorship_score,
        confidence_score: ev.score.confidence_score,
        priority_band: ev.score.priority_band,
      })),
      pipeline_matches: pipelineMatches,
      meta: {
        rows_read: rowsRead,
        neurons_used: neuronsUsed,
      },
      request_id: c.get('requestId'),
    });
  });
}
