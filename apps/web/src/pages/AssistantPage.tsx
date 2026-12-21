import type { EvidenceClass, PriorityBand } from '@airborn/shared';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { EvidenceClassBadge, ForecastBadge, PriorityBadge, StatusPill } from '../components/Badges';
import { apiFetch, formatIstDate, formatLabel, type ApiUser } from '../lib/api';

interface AssistantStatusResponse {
  active_tier: 'tier_1_fts5' | 'tier_2_vectorize' | 'tier_3_workers_ai';
  tiers: {
    tier_1_fts5: { enabled: boolean; cost: string };
    tier_2_vectorize: { enabled: boolean; flag: boolean };
    tier_3_workers_ai: { enabled: boolean; flag: boolean };
  };
  neurons_quota: {
    used: number;
    limit: number;
    remaining: number;
    ratio: number;
    state: string;
  };
  starter_prompts: string[];
  configured_cities: string[];
  configured_categories: string[];
}

interface AssistantCitation {
  citation_id: string;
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

interface AssistantMatchedEvent {
  id: string;
  title: string;
  city: string;
  venue_name: string | null;
  start_at_utc: string | null;
  status: string;
  verification_status: string;
  primary_url: string;
  categories: string[];
  organizer_name: string | null;
  organizer_email: string | null;
  organizer_whatsapp: string | null;
  overall_score: number;
  relevance_score: number;
  sponsorship_score: number;
  confidence_score: number;
  priority_band: PriorityBand;
}

interface AssistantQueryResponse {
  ok: boolean;
  tier_used: 'tier_1_fts5' | 'tier_2_vectorize' | 'tier_3_workers_ai';
  fallback_reason: string | null;
  parsed_intent: {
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
  };
  answer: {
    headline: string;
    summary_points: string[];
    caveats: string[];
    ai_narrative: string | null;
  };
  citations: AssistantCitation[];
  matched_events: AssistantMatchedEvent[];
  pipeline_matches: Array<{
    id: string;
    event_id: string;
    stage: string;
    event_title: string;
    event_city: string;
    next_action: string | null;
    next_action_due_utc: string | null;
    primary_url: string;
  }>;
  meta: {
    rows_read: number;
    neurons_used: number;
  };
}

interface ConversationTurn {
  id: string;
  question: string;
  askedAtIso: string;
  response: AssistantQueryResponse;
}

const TIER_LABELS: Record<AssistantStatusResponse['active_tier'], string> = {
  tier_1_fts5: 'Tier 1 · Deterministic D1 FTS5 (₹0 · 0 Neurons)',
  tier_2_vectorize: 'Tier 2 · Vectorize Semantic Recall + FTS5',
  tier_3_workers_ai: 'Tier 3 · Workers AI Cited Synthesis',
};

export function AssistantPage({ user }: { user: ApiUser }) {
  const canPlan = user.role === 'admin' || user.role === 'planner';
  const [status, setStatus] = useState<AssistantStatusResponse | null>(null);
  const [question, setQuestion] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [includeForecasts, setIncludeForecasts] = useState(true);
  const [includeCompleted, setIncludeCompleted] = useState(false);

  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<AssistantStatusResponse>('/api/v1/assistant/status')
      .then((res) => setStatus(res))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load assistant capabilities'));
  }, []);

  async function runQuery(promptText: string) {
    const trimmed = promptText.trim();
    if (trimmed.length < 3) return;
    setAsking(true);
    setError(null);
    setBanner(null);
    try {
      const res = await apiFetch<AssistantQueryResponse>('/api/v1/assistant/query', {
        method: 'POST',
        body: JSON.stringify({
          question: trimmed,
          city: cityFilter || undefined,
          category: categoryFilter || undefined,
          include_forecasts: includeForecasts,
          include_completed: includeCompleted,
          max_results: 6,
        }),
      });
      setTurns((prev) => [
        {
          id: `${Date.now()}`,
          question: trimmed,
          askedAtIso: new Date().toISOString(),
          response: res,
        },
        ...prev,
      ]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Research query failed');
    } finally {
      setAsking(false);
    }
  }

  async function handleQuickAddToPipeline(eventId: string, title: string) {
    setError(null);
    setBanner(null);
    try {
      await apiFetch('/api/v1/pipeline', {
        method: 'POST',
        body: JSON.stringify({ event_id: eventId, stage: 'identified' }),
      });
      setBanner(`Added "${title}" to Sponsorship Pipeline (Identified).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add event to pipeline');
    }
  }

  return (
    <div className="space-y-6">
      {/* Header & Active Tier Pill */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-[11px] font-semibold tracking-[1.76px] text-[var(--ab-accent-text)]">
            RESEARCH &nbsp;/&nbsp; CITED ASSISTANT
          </p>
          <h1 className="font-['Manrope',sans-serif] text-[30px] leading-[36px] font-semibold tracking-[-0.6px] text-[var(--ab-ink)]">
            Research assistant
          </h1>
          <p className="text-[13px] text-[var(--ab-ink-secondary)]">
            Ask about Maharashtra outdoor events, sponsorship evidence, organizer contacts, and pipeline status. Every answer cites verifiable D1 source URLs.
          </p>
        </div>

        {status && (
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill label={TIER_LABELS[status.active_tier]} tone="positive" />
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-[5px] bg-[var(--ab-surface)] border border-[var(--ab-border)] text-[var(--ab-ink-muted)]">
              Neurons: {status.neurons_quota.used.toLocaleString()} / {status.neurons_quota.limit.toLocaleString()}
            </span>
          </div>
        )}
      </div>

      {banner && (
        <div className="bg-[var(--ab-badge-pos-bg)] border border-[var(--ab-alert-ok-border)] rounded-[6px] px-4 py-2.5 text-[12px] text-[var(--ab-badge-pos-text)]">
          {banner}
        </div>
      )}
      {error && (
        <div className="bg-[var(--ab-badge-crit-bg)] border border-[var(--ab-alert-err-border)] rounded-[6px] px-4 py-2.5 text-[12px] text-[var(--ab-badge-crit-text)]">
          {error}
        </div>
      )}

      {/* Query Composer & Scope Controls */}
      <section className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-5 space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runQuery(question);
          }}
          className="space-y-3"
        >
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask e.g. 'Which upcoming trail runs in Nashik or Pune have apparel sponsorship signals?'"
              aria-label="Research question"
              className="flex-1 px-3.5 py-2.5 text-[13px] rounded-[6px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-muted)] focus:outline-none focus:border-[var(--ab-accent)]"
            />
            <button
              type="submit"
              disabled={asking || question.trim().length < 3}
              className="px-5 py-2.5 rounded-[6px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] text-[13px] font-semibold disabled:opacity-50 transition cursor-pointer shrink-0"
            >
              {asking ? 'Searching D1…' : 'Ask with citations'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--ab-ink-secondary)]">
            <select
              value={cityFilter}
              onChange={(e) => setCityFilter(e.target.value)}
              aria-label="Scope city"
              className="px-2.5 py-1.5 rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)] text-[12px]"
            >
              <option value="">All configured cities</option>
              {(status?.configured_cities ?? ['Nashik', 'Mumbai', 'Pune']).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Scope discipline"
              className="px-2.5 py-1.5 rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)] text-[12px]"
            >
              <option value="">All disciplines</option>
              {(status?.configured_categories ?? []).map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeForecasts}
                onChange={(e) => setIncludeForecasts(e.target.checked)}
              />
              <span>Include Forecast (inferred)</span>
            </label>

            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeCompleted}
                onChange={(e) => setIncludeCompleted(e.target.checked)}
              />
              <span>Include completed past editions</span>
            </label>
          </div>
        </form>

        {/* One-Click Starter Prompts */}
        {status && status.starter_prompts.length > 0 && (
          <div className="pt-2 border-t border-[var(--ab-border)] space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-[1.2px] text-[var(--ab-ink-muted)]">
              Suggested research prompts
            </p>
            <div className="flex flex-wrap gap-2">
              {status.starter_prompts.map((prompt, idx) => (
                <button
                  key={idx}
                  type="button"
                  disabled={asking}
                  onClick={() => runQuery(prompt)}
                  className="text-left px-3 py-1.5 rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] hover:border-[var(--ab-accent)] text-[12px] text-[var(--ab-ink)] transition cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Research Answers & Citation Ledger */}
      {turns.length === 0 ? (
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-8 text-center space-y-2">
          <p className="text-[14px] font-semibold text-[var(--ab-ink)]">
            Zero-hallucination cited event &amp; sponsorship retrieval
          </p>
          <p className="text-[12px] text-[var(--ab-ink-muted)] max-w-xl mx-auto">
            Click any starter prompt above or ask your own question. Tier 1 runs entirely on Cloudflare D1 FTS5 + deterministic scoring (`0` AI Neurons), linking every answer back to its official website URL and verbatim sponsorship snippet.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {turns.map((turn) => {
            const { response: res } = turn;
            const filterChips = [
              ...res.parsed_intent.cities.map((c) => `City: ${c}`),
              ...res.parsed_intent.categories.map((cat) => `Discipline: ${cat}`),
              ...res.parsed_intent.priority_bands.map((b) => `Band: ${b}`),
              ...res.parsed_intent.opportunity_types.map((o) => `Tier: ${formatLabel(o)}`),
              ...(res.parsed_intent.confirmed_evidence_only ? ['Confirmed availability only'] : []),
              ...(res.parsed_intent.contactable_only ? ['Has business contact'] : []),
              ...(res.parsed_intent.wants_forecasts ? ['Forecasts included'] : []),
              ...(res.parsed_intent.wants_completed ? ['Past editions included'] : []),
              ...(res.parsed_intent.fts_tokens.length ? [`FTS5: ${res.parsed_intent.fts_tokens.join(', ')}`] : []),
            ];

            return (
              <article
                key={turn.id}
                className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-5 sm:p-6 space-y-5"
              >
                {/* Question & Retrieval Metadata */}
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ab-border)] pb-3.5">
                  <div className="space-y-1">
                    <p className="text-[11px] font-semibold uppercase tracking-[1.3px] text-[var(--ab-accent-text)]">
                      Research Query
                    </p>
                    <h2 className="font-['Manrope',sans-serif] text-[19px] font-semibold text-[var(--ab-ink)]">
                      {turn.question}
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <StatusPill label={TIER_LABELS[res.tier_used]} tone="positive" />
                    <span className="px-2 py-0.5 rounded bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[var(--ab-ink-muted)]">
                      {res.meta.rows_read} D1 rows read · {res.meta.neurons_used} Neurons
                    </span>
                  </div>
                </div>

                {filterChips.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {filterChips.map((chip, idx) => (
                      <span
                        key={idx}
                        className="text-[11px] font-medium px-2 py-0.5 rounded bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[var(--ab-ink-secondary)]"
                      >
                        {chip}
                      </span>
                    ))}
                  </div>
                )}

                {res.fallback_reason && (
                  <div className="rounded-[6px] border border-[var(--ab-alert-rev-border)] bg-[var(--ab-badge-rev-bg)] px-3.5 py-2 text-[11px] text-[var(--ab-badge-rev-text)]">
                    Graceful fallback active: {res.fallback_reason.replace(/_/g, ' ')}
                  </div>
                )}

                {/* Grounded Synthesis */}
                <div className="bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] rounded-[6px] p-4 space-y-2.5">
                  <p className="text-[14px] font-semibold text-[var(--ab-ink)]">{res.answer.headline}</p>
                  {res.answer.ai_narrative && (
                    <p className="text-[13px] text-[var(--ab-ink)] leading-relaxed">{res.answer.ai_narrative}</p>
                  )}
                  <ul className="space-y-1.5 text-[12.5px] text-[var(--ab-ink-secondary)] list-disc pl-4">
                    {res.answer.summary_points.map((pt, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {pt}
                      </li>
                    ))}
                  </ul>
                  {res.answer.caveats.length > 0 && (
                    <div className="pt-2 border-t border-[var(--ab-border)] text-[11px] text-[var(--ab-ink-muted)] space-y-1">
                      {res.answer.caveats.map((cav, idx) => (
                        <p key={idx}>Note: {cav}</p>
                      ))}
                    </div>
                  )}
                </div>

                {/* Matched Event Cards */}
                {res.matched_events.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="text-[12px] font-semibold uppercase tracking-[1.2px] text-[var(--ab-ink-muted)]">
                      Matched Events ({res.matched_events.length})
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {res.matched_events.map((ev) => (
                        <div
                          key={ev.id}
                          className="p-3.5 rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] flex flex-col justify-between gap-2.5"
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <PriorityBadge band={ev.priority_band} />
                                {ev.status === 'forecast_inferred' && <ForecastBadge />}
                                {ev.status === 'completed' && <StatusPill label="Completed" tone="neutral" />}
                              </div>
                              <span className="text-[11px] font-semibold text-[var(--ab-ink)]">
                                Fit {ev.overall_score.toFixed(1)} · Conf {ev.confidence_score.toFixed(0)}%
                              </span>
                            </div>
                            <Link
                              to={`/events/${ev.id}`}
                              className="block text-[14px] font-semibold text-[var(--ab-ink)] hover:underline"
                            >
                              {ev.title}
                            </Link>
                            <p className="text-[11.5px] text-[var(--ab-ink-muted)]">
                              {ev.city} · {formatIstDate(ev.start_at_utc)} · {ev.categories.join(', ')}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--ab-border)] text-[11px]">
                            <div className="flex items-center gap-3">
                              <Link to={`/events/${ev.id}`} className="font-semibold text-[var(--ab-accent-text)] hover:underline">
                                Event profile →
                              </Link>
                              <a
                                href={ev.primary_url}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[var(--ab-ink-muted)] hover:underline"
                              >
                                Official site ↗
                              </a>
                            </div>
                            {canPlan && ev.status !== 'completed' && (
                              <button
                                type="button"
                                onClick={() => handleQuickAddToPipeline(ev.id, ev.title)}
                                className="px-2.5 py-1 rounded bg-[var(--ab-surface)] border border-[var(--ab-border-control)] font-semibold text-[var(--ab-ink)] hover:border-[var(--ab-accent)] cursor-pointer"
                              >
                                + Pipeline
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Verifiable Source Citations Ledger */}
                {res.citations.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-[12px] font-semibold uppercase tracking-[1.2px] text-[var(--ab-ink-muted)]">
                      Verifiable Source Citations ({res.citations.length})
                    </h3>
                    <div className="space-y-2">
                      {res.citations.map((cit) => (
                        <div
                          key={cit.citation_id}
                          className="p-3 rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface)] text-[12px] space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)]">
                                [{cit.citation_id}]
                              </span>
                              <Link
                                to={`/events/${cit.event_id}`}
                                className="font-semibold text-[var(--ab-ink)] hover:underline"
                              >
                                {cit.event_title} ({cit.city})
                              </Link>
                              {cit.evidence_class !== 'event_listing' ? (
                                <EvidenceClassBadge evidenceClass={cit.evidence_class} />
                              ) : (
                                <StatusPill label="Official event listing" tone="neutral" />
                              )}
                            </div>
                            <a
                              href={cit.source_url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[11px] font-semibold text-[var(--ab-accent-text)] hover:underline"
                            >
                              Verify source URL ↗
                            </a>
                          </div>
                          <p className="text-[var(--ab-ink-secondary)] leading-relaxed">
                            &ldquo;{cit.snippet}&rdquo;
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
