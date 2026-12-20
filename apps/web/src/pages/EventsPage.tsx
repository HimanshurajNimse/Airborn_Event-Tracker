import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ForecastBadge,
  NeedsVerificationBadge,
  ScorePill,
  StatusPill,
  pickEditorialPhoto,
} from '../components/Badges';
import { apiFetch, formatIstDate, type ScoredEvent } from '../lib/api';

interface EventsApiResponse {
  events: ScoredEvent[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  meta: { rows_read: number };
}

export function EventsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [events, setEvents] = useState<ScoredEvent[]>([]);
  const [cities, setCities] = useState<string[]>(['Nashik', 'Mumbai', 'Pune']);
  const [categories, setCategories] = useState<string[]>([
    'Running',
    'Trail running',
    'Functional fitness',
    'Fitness',
    'Cycling',
    'Endurance',
    'Community',
    'Other',
  ]);

  const [selectedCity, setSelectedCity] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [selectedBand, setSelectedBand] = useState<string>('');
  const [selectedStatus, setSelectedStatus] = useState<string>('');
  const [needsVerificationOnly, setNeedsVerificationOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<string>('overall_score');
  const [query, setQuery] = useState<string>(() => searchParams.get('q') ?? '');
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [rowsRead, setRowsRead] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const urlQ = searchParams.get('q') ?? '';
    if (urlQ !== query) {
      setQuery(urlQ);
      setPage(1);
    }
  }, [searchParams]);

  useEffect(() => {
    apiFetch<{ preferences: { cities?: string[]; categories?: string[] } }>('/api/v1/preferences')
      .then((res) => {
        if (res.preferences.cities?.length) setCities(res.preferences.cities);
        if (res.preferences.categories?.length) setCategories(res.preferences.categories);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (selectedCity) params.set('city', selectedCity);
    if (selectedCategory) params.set('category', selectedCategory);
    if (selectedBand) params.set('band', selectedBand);
    if (selectedStatus) params.set('status', selectedStatus);
    if (needsVerificationOnly) params.set('needs_verification', 'true');
    if (sortBy) params.set('sort', sortBy);
    if (query.trim()) params.set('q', query.trim());
    params.set('page', String(page));
    params.set('page_size', '15');

    apiFetch<EventsApiResponse>(`/api/v1/events?${params.toString()}`)
      .then((res) => {
        setEvents(res.events);
        setTotalCount(res.total);
        setTotalPages(res.total_pages);
        setRowsRead(res.meta?.rows_read ?? 0);
      })
      .finally(() => setLoading(false));
  }, [selectedCity, selectedCategory, selectedBand, selectedStatus, needsVerificationOnly, sortBy, query, page]);

  function resetPageAndSet<T>(setter: (v: T) => void, val: T) {
    setPage(1);
    setter(val);
  }

  function handleQueryInput(nextVal: string) {
    setPage(1);
    setQuery(nextVal);
    if (nextVal.trim()) {
      setSearchParams({ q: nextVal.trim() }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
  }

  return (
    <div className="space-y-[20px]">
      {/* Page Introduction */}
      <div className="space-y-[3px]">
        <p className="text-[10px] font-semibold leading-[14px] tracking-[1.7px] text-[var(--ab-ink-muted)] uppercase">
          EVENT INTELLIGENCE &nbsp;/&nbsp; DISCOVERY
        </p>
        <h1 className="font-display text-[36px] sm:text-[42px] font-bold leading-[1.2] tracking-[-0.84px] text-[var(--ab-ink)]">
          Discover events
        </h1>
        <p className="text-[14px] leading-[19px] text-[var(--ab-ink-muted)]">
          Find outdoor events by location, discipline and AIRBORN sponsorship fit.
        </p>
      </div>

      {/* Discovery Filters Card */}
      <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[14px]">
        <div className="flex flex-wrap items-center gap-[8px]">
          <button
            type="button"
            onClick={() => resetPageAndSet(setSelectedCity, '')}
            className={`px-[12px] py-[7px] rounded-[5px] text-[12px] leading-[16px] font-semibold border transition cursor-pointer ${
              selectedCity === ''
                ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] border-[var(--ab-btn-primary-bg)]'
                : 'bg-[var(--ab-surface)] text-[var(--ab-ink-muted)] border-[var(--ab-border-control)] hover:border-[var(--ab-accent)] hover:text-[var(--ab-ink)]'
            }`}
          >
            All cities
          </button>
          {cities.map((city) => (
            <button
              key={city}
              type="button"
              onClick={() => resetPageAndSet(setSelectedCity, city)}
              className={`px-[12px] py-[7px] rounded-[5px] text-[12px] leading-[16px] font-semibold border transition cursor-pointer ${
                selectedCity === city
                  ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] border-[var(--ab-btn-primary-bg)]'
                  : 'bg-[var(--ab-surface)] text-[var(--ab-ink-muted)] border-[var(--ab-border-control)] hover:border-[var(--ab-accent)] hover:text-[var(--ab-ink)]'
              }`}
            >
              {city}
            </button>
          ))}

          <div className="flex-1 min-w-[120px]">
            <div className="flex items-center gap-2 bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] rounded-[6px] px-[10px] py-[6px] focus-within:border-[var(--ab-accent)]">
              <img
                src="/assets/icon-search.svg"
                alt=""
                width={14}
                height={14}
                className="w-[14px] h-[14px] shrink-0 dark:invert dark:opacity-75"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => handleQueryInput(e.target.value)}
                placeholder="Search FTS5…"
                className="w-full bg-transparent text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)] focus:outline-none"
              />
            </div>
          </div>

          <select
            aria-label="Filter discipline"
            value={selectedCategory}
            onChange={(e) => resetPageAndSet(setSelectedCategory, e.target.value)}
            className="bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[6px] px-[10px] py-[7px] text-[12px] font-semibold text-[var(--ab-ink)] focus:outline-none focus:border-[var(--ab-accent)]"
          >
            <option value="">All disciplines</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter priority band"
            value={selectedBand}
            onChange={(e) => resetPageAndSet(setSelectedBand, e.target.value)}
            className="bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[6px] px-[10px] py-[7px] text-[12px] font-semibold text-[var(--ab-ink)] focus:outline-none focus:border-[var(--ab-accent)]"
          >
            <option value="">All bands</option>
            <option value="P1">P1 (75–100)</option>
            <option value="P2">P2 (55–74)</option>
            <option value="P3">P3 (30–54)</option>
            <option value="P4">P4 (0–29)</option>
          </select>

          <select
            aria-label="Filter status"
            value={selectedStatus}
            onChange={(e) => resetPageAndSet(setSelectedStatus, e.target.value)}
            className="bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[6px] px-[10px] py-[7px] text-[12px] font-semibold text-[var(--ab-ink)] focus:outline-none focus:border-[var(--ab-accent)]"
          >
            <option value="">Upcoming &amp; active</option>
            <option value="confirmed">Confirmed upcoming</option>
            <option value="forecast_inferred">Forecasts</option>
            <option value="completed">Completed (past editions)</option>
            <option value="all">All (incl. past)</option>
          </select>

          <button
            type="button"
            onClick={() => resetPageAndSet(setNeedsVerificationOnly, !needsVerificationOnly)}
            className={`px-[11px] py-[7px] rounded-[6px] text-[12px] font-semibold border transition cursor-pointer ${
              needsVerificationOnly
                ? 'bg-[var(--ab-badge-rev-bg)] text-[var(--ab-badge-rev-text)] border-[var(--ab-alert-rev-border)]'
                : 'bg-[var(--ab-surface)] text-[var(--ab-ink-muted)] border-[var(--ab-border-control)] hover:text-[var(--ab-ink)]'
            }`}
          >
            Needs review
          </button>
        </div>
      </div>

      {/* Results Heading & Sort */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-3">
          <h2 className="font-display text-[18px] font-bold leading-[25px] tracking-[-0.36px] text-[var(--ab-ink)]">
            {totalCount} {totalCount === 1 ? 'featured event' : 'featured events'}
          </h2>
          <span className="text-[11px] text-[var(--ab-ink-muted)]">D1 rows_read: {rowsRead}</span>
        </div>

        <select
          aria-label="Sort events"
          value={sortBy}
          onChange={(e) => resetPageAndSet(setSortBy, e.target.value)}
          className="bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[5px] px-[13px] py-[8px] text-[12px] font-semibold text-[var(--ab-ink-muted)] focus:outline-none focus:border-[var(--ab-accent)]"
        >
          <option value="overall_score">Sort: Fit score</option>
          <option value="start_at_utc">Sort: Soonest date (IST)</option>
          <option value="confidence_score">Sort: Source confidence</option>
        </select>
      </div>

      {/* 3-Column Editorial Event Cards Grid */}
      {loading ? (
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-10 text-center text-[13px] text-[var(--ab-ink-muted)]">
          Querying D1 FTS5 & canonical cluster index…
        </div>
      ) : events.length === 0 ? (
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-10 text-center text-[13px] text-[var(--ab-ink-muted)]">
          No outdoor events matched the selected filters.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-[12px]">
          {events.map((ev) => {
            const photoSrc = pickEditorialPhoto(ev.id, ev.categories);
            const topOpp = ev.opportunities[0];
            const fitSummary =
              topOpp?.evidence_class === 'confirmed_availability'
                ? 'Confirmed package'
                : ev.score.priority_band === 'P1'
                  ? 'High brand fit'
                  : topOpp
                    ? 'Historical sponsor signal'
                    : 'Monitor opportunity';

            return (
              <Link
                key={ev.id}
                to={`/events/${ev.id}`}
                className="group bg-[var(--ab-surface)] border border-[var(--ab-border)] hover:border-[var(--ab-accent)] rounded-[8px] overflow-hidden flex flex-col transition"
              >
                <div className="h-[145px] w-full relative overflow-hidden bg-[#252923]">
                  <img
                    src={photoSrc}
                    alt=""
                    className="w-full h-full object-cover object-[center_18%] group-hover:scale-[1.02] transition-transform duration-300"
                  />
                  {(ev.status === 'forecast_inferred' ||
                    ev.status === 'completed' ||
                    ev.verification_status === 'verified' ||
                    ev.is_conflicting ||
                    ev.score.needs_verification) && (
                    <div className="absolute top-2.5 left-2.5 flex flex-wrap gap-1.5">
                      {ev.status === 'completed' && <StatusPill label="Completed (past)" tone="neutral" />}
                      {ev.status === 'forecast_inferred' && <ForecastBadge />}
                      {ev.status !== 'completed' && ev.verification_status === 'verified' && !ev.is_conflicting && (
                        <StatusPill label="Official verified" tone="positive" />
                      )}
                      {(ev.is_conflicting || ev.score.needs_verification) && (
                        <NeedsVerificationBadge
                          label={ev.is_conflicting ? 'Conflicting sources' : 'Needs verification'}
                        />
                      )}
                    </div>
                  )}
                </div>

                <div className="p-[14px] flex-1 flex flex-col justify-between gap-[10px]">
                  <div className="space-y-[7px]">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[11px] font-semibold leading-[15px] text-[var(--ab-ink-muted)] truncate">
                        {ev.city} &nbsp;/&nbsp; {formatIstDate(ev.start_at_utc)}
                      </p>
                      <ScorePill score={ev.score.overall_score} band={ev.score.priority_band} />
                    </div>

                    <h3 className="font-display text-[19px] font-bold leading-[25px] tracking-[-0.38px] text-[var(--ab-ink)] group-hover:text-[var(--ab-accent-strong)]">
                      {ev.title}
                    </h3>

                    <p className="text-[12px] leading-[17px] text-[var(--ab-ink-muted)] line-clamp-2">
                      {ev.categories.join(', ')}
                      {ev.venue_name ? `  ·  ${ev.venue_name}` : ''}
                    </p>
                  </div>

                  <div className="space-y-[9px] pt-1">
                    <div className="h-px bg-[var(--ab-border)] w-full" />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[var(--ab-ink-muted)] truncate">{fitSummary}</span>
                      <span className="text-[12px] font-semibold text-[var(--ab-ink)] shrink-0 group-hover:underline">
                        View event &nbsp;↗
                      </span>
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-1 text-[12px] text-[var(--ab-ink-muted)]">
          <span>
            Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-3 py-1.5 font-semibold text-[var(--ab-ink)] disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Prev
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-3 py-1.5 font-semibold text-[var(--ab-ink)] disabled:opacity-40 cursor-pointer"
            >
              Next <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Editorial Honesty Note */}
      <p className="text-[10px] font-semibold leading-[14px] text-[var(--ab-ink-muted)] uppercase tracking-[0.5px]">
        EDITORIAL IMAGERY &nbsp;/&nbsp; Card photography is illustrative AIRBORN brand imagery and does not depict the
        listed events.
      </p>
    </div>
  );
}
