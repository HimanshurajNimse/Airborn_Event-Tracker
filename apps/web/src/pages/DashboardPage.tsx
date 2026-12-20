import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  EvidenceClassBadge,
  ForecastBadge,
  NeedsVerificationBadge,
  QuotaPill,
  ScorePill,
} from '../components/Badges';
import {
  apiFetch,
  formatIstDate,
  formatIstDateTime,
  formatLabel,
  type QuotaSnapshot,
  type ScoredEvent,
} from '../lib/api';

interface DashboardSummaryResponse {
  kpis: {
    total_active_events: number;
    p1_opportunities: number;
    confirmed_sponsorships: number;
    pending_submissions: number;
  };
  configured_cities: string[];
  top_events: ScoredEvent[];
  pipeline_by_stage: Array<{ stage: string; count: number }>;
  last_crawl: {
    id: string;
    job_type: string;
    status: string;
    finished_at: string | null;
    items_processed: number;
    items_written: number;
  } | null;
  crawl_watchdog: {
    stale_over_36h: boolean;
    hours_since_last_success: number | null;
  };
  quota: QuotaSnapshot;
}

export function DashboardPage() {
  const [data, setData] = useState<DashboardSummaryResponse | null>(null);
  const [recommendations, setRecommendations] = useState<ScoredEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<DashboardSummaryResponse>('/api/v1/dashboard/summary'),
      apiFetch<{ recommendations: ScoredEvent[] }>('/api/v1/recommendations?limit=10').catch(() => ({
        recommendations: [],
      })),
    ])
      .then(([summary, recs]) => {
        setData(summary);
        setRecommendations(recs.recommendations ?? []);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) {
    return (
      <div className="rounded-[8px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] p-4 text-[13px] text-[var(--ab-badge-crit-text)]">
        Failed to load overview: {error}
      </div>
    );
  }

  if (!data) {
    return <div className="text-[13px] text-[var(--ab-ink-muted)]">Loading workspace overview…</div>;
  }

  const activePipelineTotal = data.pipeline_by_stage.reduce((acc, s) => acc + Number(s.count || 0), 0);

  const reasonsByEventId = new Map(
    recommendations.map((r) => [r.id, r.recommendation_reasons ?? []]),
  );

  // Compute live per-city event counts across configured markets
  const cityCounts = data.configured_cities.map((city) => {
    const count = data.top_events.filter((e) => e.city.toLowerCase() === city.toLowerCase()).length;
    return { city, count };
  });
  const maxCityCount = Math.max(1, ...cityCounts.map((c) => c.count));

  return (
    <div className="space-y-[20px]">
      {/* Page Introduction */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-[3px]">
          <p className="text-[10px] font-semibold leading-[14px] tracking-[1.8px] text-[var(--ab-ink-muted)] uppercase">
            MAHARASHTRA &nbsp;/&nbsp; EVENT INTELLIGENCE
          </p>
          <h1 className="font-display text-[36px] sm:text-[42px] font-bold leading-[1.2] tracking-[-0.84px] text-[var(--ab-ink)]">
            Overview
          </h1>
          <p className="text-[14px] leading-[19px] text-[var(--ab-ink-muted)]">
            Your read on outdoor events and partnership opportunities across {data.configured_cities.join(', ')}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
          <QuotaPill state={data.quota.overall_state} ratio={data.quota.metrics.d1_writes.ratio} />
          <div className="bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[6px] px-[14px] py-[9px] text-[12px] font-semibold text-[var(--ab-ink)]">
            ▦ &nbsp;{data.configured_cities.length} active markets · IST
          </div>
        </div>
      </div>

      {data.crawl_watchdog.stale_over_36h && (
        <div className="rounded-[8px] border border-[var(--ab-alert-rev-border)] bg-[var(--ab-badge-rev-bg)] px-4 py-3 flex items-center justify-between gap-3">
          <div>
            <div className="text-[13px] font-semibold text-[var(--ab-ink)]">
              Crawler Watchdog · Last crawl exceeded 36-hour freshness target
            </div>
            <div className="text-[12px] text-[var(--ab-ink-muted)]">
              Scheduled GitHub Actions runs are best-effort. Check Data sources or trigger a manual sync.
            </div>
          </div>
          <Link
            to="/sources"
            className="text-[12px] font-semibold text-[var(--ab-badge-rev-text)] hover:underline whitespace-nowrap"
          >
            Action required ↗
          </Link>
        </div>
      )}

      {/* Editorial Feature Banner — "Run. Roam. Rise." (intentionally dark in both themes) */}
      <div className="bg-[#252923] dark:bg-[#1e231c] border border-transparent dark:border-[var(--ab-border)] rounded-[8px] overflow-hidden flex flex-col lg:flex-row items-stretch">
        <div className="flex-1 px-[28px] py-[24px] flex flex-col justify-center gap-[10px]">
          <p className="text-[10px] font-semibold leading-[14px] tracking-[1.8px] text-[#D7DDC9] uppercase">
            THE FIELD BRIEF &nbsp;/&nbsp; MAHARASHTRA SLATE
          </p>
          <h2 className="font-display text-[34px] sm:text-[43px] font-bold leading-[1.15] tracking-[-0.86px] text-[#F3F1EA]">
            Run. Roam. Rise.
          </h2>
          <p className="text-[15px] leading-[21px] text-[#D8DCD2]">
            Find the next event worth showing up for.
          </p>
          <div className="pt-1">
            <Link
              to="/events"
              className="inline-flex items-center bg-white border border-[#DDDCD2] rounded-[6px] px-[14px] py-[10px] text-[12px] leading-[16px] font-semibold text-[#252923] hover:bg-[#FAF9F5] transition"
            >
              Explore events &nbsp;↗
            </Link>
          </div>
        </div>
        <div className="lg:w-[510px] h-[210px] shrink-0 relative overflow-hidden">
          <img
            src="/assets/hero-trail-runner.png"
            alt="Official AIRBORN trail running photography"
            className="w-full h-full object-cover object-[center_18%]"
          />
        </div>
      </div>

      {/* Performance Metrics Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-[12px]">
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[15px] space-y-[5px]">
          <p className="text-[12px] font-semibold leading-[17px] text-[var(--ab-ink-muted)]">Events tracked</p>
          <p className="font-display text-[32px] font-bold leading-[44px] tracking-[-0.64px] text-[var(--ab-ink)]">
            {data.kpis.total_active_events}
          </p>
          <p className="text-[11px] font-semibold leading-[15px] text-[var(--ab-accent-strong)]">
            Deduplicated canonical clusters
          </p>
        </div>

        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[15px] space-y-[5px]">
          <p className="text-[12px] font-semibold leading-[17px] text-[var(--ab-ink-muted)]">High-fit events</p>
          <p className="font-display text-[32px] font-bold leading-[44px] tracking-[-0.64px] text-[var(--ab-ink)]">
            {data.kpis.p1_opportunities}
          </p>
          <p className="text-[11px] font-semibold leading-[15px] text-[var(--ab-accent-strong)]">
            P1 band · Score of 75 or higher
          </p>
        </div>

        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[15px] space-y-[5px]">
          <p className="text-[12px] font-semibold leading-[17px] text-[var(--ab-ink-muted)]">In active pipeline</p>
          <p className="font-display text-[32px] font-bold leading-[44px] tracking-[-0.64px] text-[var(--ab-ink)]">
            {activePipelineTotal}
          </p>
          <p className="text-[11px] font-semibold leading-[15px] text-[var(--ab-accent-strong)]">
            {data.kpis.confirmed_sponsorships} confirmed open packages
          </p>
        </div>

        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[15px] space-y-[5px]">
          <p className="text-[12px] font-semibold leading-[17px] text-[var(--ab-ink-muted)]">Inbound submissions</p>
          <p className="font-display text-[32px] font-bold leading-[44px] tracking-[-0.64px] text-[var(--ab-ink)]">
            {data.kpis.pending_submissions}
          </p>
          <p className="text-[11px] font-semibold leading-[15px] text-[var(--ab-accent-strong)]">
            Awaiting planner moderation
          </p>
        </div>
      </div>

      {/* Full-Width Live City Coverage Card */}
      <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[14px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-[18px] font-bold leading-[25px] tracking-[-0.36px] text-[var(--ab-ink)]">
              City coverage
            </h2>
            <p className="text-[11px] leading-[15px] text-[var(--ab-ink-muted)]">
              {data.kpis.total_active_events} tracked events across {data.configured_cities.length} configured markets
            </p>
          </div>
          <Link
            to="/events"
            className="inline-flex items-center bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[5px] px-[13px] py-[8px] text-[12px] font-semibold text-[var(--ab-ink-muted)] hover:text-[var(--ab-ink)] hover:border-[var(--ab-accent)] transition"
          >
            View city breakdown &nbsp;↗
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-1">
          {cityCounts.map(({ city, count }) => {
            const widthPct = Math.max(8, Math.round((count / maxCityCount) * 100));
            return (
              <div key={city} className="space-y-1.5">
                <div className="flex items-center justify-between text-[12px] font-semibold text-[var(--ab-ink)]">
                  <span>{city}</span>
                  <span>{count}</span>
                </div>
                <div className="w-full h-[5px] bg-[var(--ab-track)] rounded-[3px] overflow-hidden">
                  <div
                    className="h-full bg-[var(--ab-accent)] rounded-[3px] transition-all"
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Priority Opportunities List */}
      <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[16px] space-y-[10px]">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-[18px] font-bold leading-[25px] tracking-[-0.36px] text-[var(--ab-ink)]">
              Priority opportunities
            </h2>
            <p className="text-[11px] text-[var(--ab-ink-muted)]">
              Ranked deterministically on read (Overall = 0.6 × R + 0.4 × S) with separate data confidence C
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/sponsorship"
              className="inline-flex items-center bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[5px] px-[13px] py-[8px] text-[12px] font-semibold text-[var(--ab-ink-muted)] hover:text-[var(--ab-ink)] hover:border-[var(--ab-accent)] transition"
            >
              Sponsorship intel &nbsp;↗
            </Link>
            <Link
              to="/events"
              className="inline-flex items-center bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[5px] px-[13px] py-[8px] text-[12px] font-semibold text-[var(--ab-ink-muted)] hover:text-[var(--ab-ink)] hover:border-[var(--ab-accent)] transition"
            >
              View all &nbsp;↗
            </Link>
          </div>
        </div>

        <div className="divide-y divide-[var(--ab-border)]">
          {data.top_events.map((ev) => (
            <div
              key={ev.id}
              className="py-3 first:pt-2 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/events/${ev.id}`}
                    className="text-[13px] font-semibold leading-[18px] text-[var(--ab-ink)] hover:text-[var(--ab-accent-strong)] hover:underline"
                  >
                    {ev.title}
                  </Link>
                  {ev.status === 'forecast_inferred' && <ForecastBadge />}
                  {(ev.score.needs_verification || ev.is_conflicting) && (
                    <NeedsVerificationBadge label={ev.is_conflicting ? 'Conflicting sources' : 'Needs verification'} />
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--ab-ink-muted)]">
                  <span>
                    {ev.city} &nbsp;·&nbsp; {formatIstDate(ev.start_at_utc)}
                  </span>
                  {ev.categories[0] && (
                    <>
                      <span>·</span>
                      <span>{ev.categories.join(', ')}</span>
                    </>
                  )}
                  {ev.opportunities[0] && (
                    <>
                      <span>·</span>
                      <EvidenceClassBadge evidenceClass={ev.opportunities[0].evidence_class} />
                      <span>({formatLabel(ev.opportunities[0].opportunity_type)})</span>
                    </>
                  )}
                  {(reasonsByEventId.get(ev.id) ?? [])
                    .filter((r) => r.includes('planner feedback') || r.includes('not relevant'))
                    .map((reason) => (
                      <span
                        key={reason}
                        className="inline-flex items-center px-1.5 py-0.5 rounded-[4px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[10px] font-semibold text-[var(--ab-ink)]"
                      >
                        {reason}
                      </span>
                    ))}
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="text-[11px] text-[var(--ab-ink-muted)]">
                  Conf {Math.round(ev.score.confidence_score)}% · {ev.source_count} src
                </span>
                <ScorePill score={ev.score.overall_score} band={ev.score.priority_band} />
                <Link
                  to={`/events/${ev.id}`}
                  className="rounded-[5px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] hover:border-[var(--ab-ink)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ab-ink)] transition"
                >
                  Inspect ↗
                </Link>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Footer Data Note */}
      <p className="text-[10px] font-semibold leading-[14px] text-[var(--ab-ink-muted)] uppercase tracking-[0.6px]">
        LOCAL D1 WORKSPACE &nbsp;/&nbsp; Last crawl{' '}
        {data.last_crawl?.finished_at ? formatIstDateTime(data.last_crawl.finished_at) : 'Pending'}
      </p>
    </div>
  );
}
