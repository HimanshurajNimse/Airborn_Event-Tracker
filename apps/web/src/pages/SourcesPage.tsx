import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { StatusPill } from '../components/Badges';
import { apiFetch, formatIstDateTime, type ApiUser } from '../lib/api';

interface SourceRow {
  id: string;
  name: string;
  url_pattern: string;
  base_url: string;
  cities_json: string;
  discovery_method: string;
  tos_audit_result: string;
  robots_audit_result: string;
  permission_status: 'approved' | 'candidate_only' | 'restricted' | 'disabled';
  is_enabled: number;
  priority_tier: 'high' | 'low';
  crawl_interval_hours: number;
  rate_limit_seconds: number;
  consecutive_failures: number;
  paused_reason: string | null;
  last_success_at: string | null;
}

interface DiscoveryRunRow {
  id: string;
  run_type: string;
  trigger_source: string;
  status: string;
  sources_checked: number;
  events_discovered: number;
  duplicates_merged: number;
  duplicate_rate: number;
  errors_json: string;
  started_at: string;
  finished_at: string | null;
}

interface JobRunRow {
  id: string;
  job_type: string;
  trigger_source: string;
  status: string;
  items_processed: number;
  items_written: number;
  duplicates_merged: number;
  started_at: string;
  finished_at: string | null;
}

export function SourcesPage({ user }: { user: ApiUser }) {
  const navigate = useNavigate();
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [discoveryRuns, setDiscoveryRuns] = useState<DiscoveryRunRow[]>([]);
  const [jobRuns, setJobRuns] = useState<JobRunRow[]>([]);
  const [cities, setCities] = useState<string[]>(['Nashik', 'Mumbai', 'Pune']);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [verifyAllBusy, setVerifyAllBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Manual URL form state
  const [showPastePanel, setShowPastePanel] = useState(false);
  const [pasteUrl, setPasteUrl] = useState('');
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteCity, setPasteCity] = useState('Mumbai');
  const [pasteCategory, setPasteCategory] = useState('Running');
  const [pasteNotes, setPasteNotes] = useState('');

  // New Source form state
  const [showNewSourcePanel, setShowNewSourcePanel] = useState(false);
  const [newSrcId, setNewSrcId] = useState('');
  const [newSrcName, setNewSrcName] = useState('');
  const [newSrcUrl, setNewSrcUrl] = useState('');
  const [newSrcMethod, setNewSrcMethod] = useState('rss');
  const [newSrcStatus, setNewSrcStatus] = useState<'approved' | 'candidate_only'>('candidate_only');
  const [newSrcTos, setNewSrcTos] = useState('');
  const [newSrcRobots, setNewSrcRobots] = useState('');

  async function loadAll() {
    const [srcRes, histRes, prefRes] = await Promise.all([
      apiFetch<{ sources: SourceRow[] }>('/api/v1/admin/sources'),
      apiFetch<{ runs: JobRunRow[]; discovery_runs: DiscoveryRunRow[] }>('/api/v1/discovery/history'),
      apiFetch<{ preferences: { cities?: string[] } }>('/api/v1/preferences').catch(() => ({
        preferences: { cities: ['Nashik', 'Mumbai', 'Pune'] },
      })),
    ]);
    setSources(srcRes.sources);
    setJobRuns(histRes.runs);
    setDiscoveryRuns(histRes.discovery_runs);
    if (prefRes.preferences.cities?.length) {
      setCities(prefRes.preferences.cities);
      setPasteCity(prefRes.preferences.cities[0]!);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function toggleSource(src: SourceRow) {
    setMessage(null);
    try {
      await apiFetch(`/api/v1/admin/sources/${src.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_enabled: src.is_enabled !== 1 }),
      });
      setMessage({ type: 'ok', text: `Updated ${src.name}.` });
      await loadAll();
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Source update blocked by governance gate',
      });
    }
  }

  async function triggerCrawlRun() {
    setMessage(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/v1/admin/discovery/run', {
        method: 'POST',
      });
      setMessage({ type: 'ok', text: res.message });
      await loadAll();
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to trigger discovery run' });
    }
  }

  async function triggerVerifyAllInternet() {
    setVerifyAllBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch<{
        summary: { checked: number; verified_upcoming: number; marked_completed: number };
      }>('/api/v1/admin/verify-all-internet', { method: 'POST' });
      setMessage({
        type: 'ok',
        text: `Internet verification agent checked ${res.summary.checked} events: ${res.summary.verified_upcoming} verified upcoming on official sites, ${res.summary.marked_completed} past 2026 editions marked completed.`,
      });
      await loadAll();
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to run internet verification agent',
      });
    } finally {
      setVerifyAllBusy(false);
    }
  }

  async function submitManualUrl(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const res = await apiFetch<{ event_id: string }>('/api/v1/admin/discovery/paste-url', {
        method: 'POST',
        body: JSON.stringify({
          url: pasteUrl.trim(),
          title_hint: pasteTitle.trim(),
          city: pasteCity,
          category: pasteCategory,
          notes: pasteNotes.trim() || undefined,
        }),
      });
      setShowPastePanel(false);
      setPasteUrl('');
      setPasteTitle('');
      setPasteNotes('');
      navigate(`/events/${res.event_id}`);
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Manual URL rejected by SSRF/schema check',
      });
    }
  }

  async function submitNewSource(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiFetch('/api/v1/admin/sources', {
        method: 'POST',
        body: JSON.stringify({
          id: newSrcId.trim(),
          name: newSrcName.trim(),
          base_url: newSrcUrl.trim(),
          url_pattern: `${newSrcUrl.trim().replace(/\/$/, '')}/*`,
          cities,
          discovery_method: newSrcMethod,
          tos_audit_result: newSrcTos.trim(),
          robots_audit_result: newSrcRobots.trim(),
          permission_status: newSrcStatus,
          is_enabled: newSrcStatus === 'approved',
          priority_tier: 'high',
          crawl_interval_hours: 24,
          rate_limit_seconds: 3,
        }),
      });
      setShowNewSourcePanel(false);
      setNewSrcId('');
      setNewSrcName('');
      setNewSrcUrl('');
      setNewSrcTos('');
      setNewSrcRobots('');
      setMessage({ type: 'ok', text: 'Registered source in governance ledger.' });
      await loadAll();
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create source' });
    }
  }

  const healthyCount = sources.filter(
    (s) => s.permission_status === 'approved' && s.is_enabled === 1 && s.consecutive_failures === 0,
  ).length;
  const candidateCount = sources.filter((s) => s.permission_status === 'candidate_only').length;
  const failedOrPausedCount = sources.filter((s) => s.consecutive_failures > 0 || Boolean(s.paused_reason)).length;
  const latestDupRate = discoveryRuns[0]?.duplicate_rate;

  const visibleSources = sources.filter((s) => {
    if (statusFilter === 'active') return s.permission_status === 'approved' && s.is_enabled === 1;
    if (statusFilter === 'candidate') return s.permission_status === 'candidate_only';
    return true;
  });

  return (
    <div className="space-y-[20px]">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-[4px]">
          <p className="text-[10px] font-semibold leading-[14px] tracking-[1.7px] text-[var(--ab-ink-muted)] uppercase">
            ADMINISTRATION &nbsp;/&nbsp; MONITORING
          </p>
          <h1 className="font-display text-[36px] sm:text-[42px] font-bold leading-[1.2] tracking-[-0.84px] text-[var(--ab-ink)]">
            Data sources
          </h1>
          <p className="text-[14px] leading-[20px] text-[var(--ab-ink-muted)]">
            Monitor feed freshness, ToS/robots.txt governance and recent sync activity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {(user.role === 'planner' || user.role === 'admin') && (
            <button
              type="button"
              onClick={() => setShowPastePanel((v) => !v)}
              className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-[14px] py-[10px] text-[12px] font-semibold text-[var(--ab-ink)] hover:bg-[var(--ab-surface-subtle)] transition cursor-pointer"
            >
              Paste event URL
            </button>
          )}
          {user.role === 'admin' && (
            <button
              type="button"
              onClick={() => setShowNewSourcePanel((v) => !v)}
              className="rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-[14px] py-[10px] text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] transition cursor-pointer"
            >
              + &nbsp;Add source
            </button>
          )}
        </div>
      </div>

      {message && (
        <div
          className={`rounded-[8px] border px-4 py-3 text-[12px] font-medium ${
            message.type === 'ok'
              ? 'border-[var(--ab-alert-ok-border)] bg-[var(--ab-badge-pos-bg)] text-[var(--ab-badge-pos-text)]'
              : 'border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] text-[var(--ab-badge-crit-text)]'
          }`}
        >
          {message.text}
        </div>
      )}

      {/* Manual Public HTTPS URL Form */}
      {showPastePanel && (
        <form
          onSubmit={submitManualUrl}
          className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-5 space-y-3"
        >
          <div className="text-[14px] font-bold font-display text-[var(--ab-ink)]">
            Index permitted public event URL (SSRF-protected HTTPS)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input
              type="url"
              required
              value={pasteUrl}
              onChange={(e) => setPasteUrl(e.target.value)}
              placeholder="https://organizer.example.org/events/pune-trail-25k"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
            <input
              type="text"
              required
              value={pasteTitle}
              onChange={(e) => setPasteTitle(e.target.value)}
              placeholder="Event title (e.g. Pune Sinhagad Trail 25K 2027)"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <select
              value={pasteCity}
              onChange={(e) => setPasteCity(e.target.value)}
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)]"
            >
              {cities.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={pasteCategory}
              onChange={(e) => setPasteCategory(e.target.value)}
              placeholder="Category (e.g. Trail running)"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
            <input
              type="text"
              value={pasteNotes}
              onChange={(e) => setPasteNotes(e.target.value)}
              placeholder="Optional sponsorship / source note"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPastePanel(false)}
              className="px-3 py-1.5 text-[12px] text-[var(--ab-ink-muted)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-4 py-2 text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] cursor-pointer"
            >
              Index event URL
            </button>
          </div>
        </form>
      )}

      {/* Register New Source Form */}
      {showNewSourcePanel && user.role === 'admin' && (
        <form
          onSubmit={submitNewSource}
          className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-5 space-y-3"
        >
          <div className="text-[14px] font-bold font-display text-[var(--ab-ink)]">
            Register source in governance ledger
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              type="text"
              required
              value={newSrcId}
              onChange={(e) => setNewSrcId(e.target.value)}
              placeholder="src_nashik_cycling_club"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)] font-mono"
            />
            <input
              type="text"
              required
              value={newSrcName}
              onChange={(e) => setNewSrcName(e.target.value)}
              placeholder="Nashik Cycling Club Public Feed"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
            <input
              type="url"
              required
              value={newSrcUrl}
              onChange={(e) => setNewSrcUrl(e.target.value)}
              placeholder="https://nashikcycling.example.org"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <select
              value={newSrcMethod}
              onChange={(e) => setNewSrcMethod(e.target.value)}
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)]"
            >
              <option value="rss">RSS / Atom</option>
              <option value="sitemap">XML Sitemap</option>
              <option value="json_ld">Schema.org JSON-LD</option>
              <option value="html">Public HTML</option>
            </select>
            <select
              value={newSrcStatus}
              onChange={(e) => setNewSrcStatus(e.target.value as 'approved' | 'candidate_only')}
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)]"
            >
              <option value="candidate_only">Candidate Only (Disabled)</option>
              <option value="approved">Approved (ToS & robots cleared)</option>
            </select>
            <input
              type="text"
              required
              value={newSrcTos}
              onChange={(e) => setNewSrcTos(e.target.value)}
              placeholder="ToS audit note"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
            <input
              type="text"
              required
              value={newSrcRobots}
              onChange={(e) => setNewSrcRobots(e.target.value)}
              placeholder="robots.txt audit"
              className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewSourcePanel(false)}
              className="px-3 py-1.5 text-[12px] text-[var(--ab-ink-muted)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-4 py-2 text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] cursor-pointer"
            >
              Save audit & register
            </button>
          </div>
        </form>
      )}

      {/* Source Health Totals Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-[12px]">
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[14px] space-y-[6px]">
          <p className="text-[10px] font-semibold tracking-[1.7px] text-[var(--ab-ink-muted)]">REGISTERED SOURCES</p>
          <p className="font-display text-[29px] font-bold leading-[38px] text-[var(--ab-ink)]">{sources.length}</p>
          <p className="text-[11px] text-[var(--ab-ink-muted)]">Across {cities.length} configured markets</p>
        </div>

        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[14px] space-y-[6px]">
          <p className="text-[10px] font-semibold tracking-[1.7px] text-[var(--ab-ink-muted)]">HEALTHY & ACTIVE</p>
          <p className="font-display text-[29px] font-bold leading-[38px] text-[var(--ab-ink)]">{healthyCount}</p>
          <p className="text-[11px] text-[var(--ab-ink-muted)]">Approved ToS & robots.txt</p>
        </div>

        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[14px] space-y-[6px]">
          <p className="text-[10px] font-semibold tracking-[1.7px] text-[var(--ab-ink-muted)]">CANDIDATE ONLY</p>
          <p className="font-display text-[29px] font-bold leading-[38px] text-[var(--ab-ink)]">{candidateCount}</p>
          <p className="text-[11px] text-[var(--ab-ink-muted)]">Held disabled pending terms clearance</p>
        </div>

        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[14px] space-y-[6px]">
          <p className="text-[10px] font-semibold tracking-[1.7px] text-[var(--ab-ink-muted)]">FAILED / PAUSED</p>
          <p className="font-display text-[29px] font-bold leading-[38px] text-[var(--ab-ink)]">{failedOrPausedCount}</p>
          <p className="text-[11px] text-[var(--ab-ink-muted)]">Auto-paused after 5 consecutive errors</p>
        </div>
      </div>

      {/* Connector Health Table Card */}
      <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[12px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-[20px] font-bold leading-[28px] tracking-[-0.4px] text-[var(--ab-ink)]">
            Connector health
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter connector status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[5px] px-[13px] py-[8px] text-[12px] font-semibold text-[var(--ab-ink-muted)] focus:outline-none"
            >
              <option value="">All statuses</option>
              <option value="active">Healthy & Active</option>
              <option value="candidate">Candidate Only</option>
            </select>

            {(user.role === 'planner' || user.role === 'admin') && (
              <button
                type="button"
                disabled={verifyAllBusy}
                onClick={triggerVerifyAllInternet}
                className="bg-[var(--ab-surface)] border border-[var(--ab-border-control)] hover:bg-[var(--ab-surface-subtle)] rounded-[6px] px-[14px] py-[8px] text-[12px] font-semibold text-[var(--ab-ink)] disabled:opacity-50 transition cursor-pointer"
              >
                {verifyAllBusy ? 'Verifying…' : '✓  Verify all on internet'}
              </button>
            )}

            {user.role === 'admin' && (
              <button
                type="button"
                onClick={triggerCrawlRun}
                className="bg-[var(--ab-surface)] border border-[var(--ab-border-control)] hover:bg-[var(--ab-surface-subtle)] rounded-[6px] px-[14px] py-[8px] text-[12px] font-semibold text-[var(--ab-ink)] transition cursor-pointer"
              >
                ↻ &nbsp;Run sync
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead>
              <tr className="bg-[var(--ab-table-head)] text-[var(--ab-ink-muted)] text-[11px] font-semibold">
                <th className="py-2 px-3 rounded-l-[4px] text-[var(--ab-ink)]">Source</th>
                <th className="py-2 px-3">Type</th>
                <th className="py-2 px-3">Health / Governance</th>
                <th className="py-2 px-3">ToS & robots.txt audit</th>
                <th className="py-2 px-3">Last sync (IST)</th>
                <th className="py-2 px-3">Cadence</th>
                {user.role === 'admin' && <th className="py-2 px-3 rounded-r-[4px] text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ab-border)]">
              {visibleSources.map((src) => (
                <tr key={src.id} className="hover:bg-[var(--ab-surface-subtle)]">
                  <td className="py-3 px-3">
                    <div className="font-semibold text-[var(--ab-ink)]">{src.name}</div>
                    <div className="text-[11px] text-[var(--ab-ink-faint)] truncate max-w-[250px]">{src.url_pattern}</div>
                  </td>
                  <td className="py-3 px-3 text-[var(--ab-ink-muted)]">{src.discovery_method}</td>
                  <td className="py-3 px-3">
                    {src.permission_status === 'approved' && src.is_enabled === 1 ? (
                      <StatusPill label="Healthy" tone="positive" />
                    ) : src.permission_status === 'candidate_only' ? (
                      <StatusPill label="Candidate only" tone="review" />
                    ) : (
                      <StatusPill label={src.permission_status} tone="neutral" />
                    )}
                  </td>
                  <td className="py-3 px-3 max-w-xs">
                    <div className="text-[var(--ab-ink)] truncate" title={src.tos_audit_result}>
                      {src.tos_audit_result}
                    </div>
                    <div className="text-[11px] text-[var(--ab-ink-muted)] truncate">robots: {src.robots_audit_result}</div>
                    {src.paused_reason && (
                      <div className="text-[11px] text-[var(--ab-badge-crit-text)]">{src.paused_reason}</div>
                    )}
                  </td>
                  <td className="py-3 px-3 text-[var(--ab-ink-muted)]">{formatIstDateTime(src.last_success_at)}</td>
                  <td className="py-3 px-3 text-[var(--ab-ink-muted)]">
                    Every {src.crawl_interval_hours}h · {src.rate_limit_seconds}s delay
                  </td>
                  {user.role === 'admin' && (
                    <td className="py-3 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSource(src)}
                        className="font-semibold text-[var(--ab-ink)] hover:underline cursor-pointer"
                      >
                        {src.is_enabled === 1 ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Discovery & Crawler Run Ledger */}
      <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[12px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-[18px] font-bold text-[var(--ab-ink)]">Recent sync & crawler ledger</h2>
          {latestDupRate !== undefined && (
            <StatusPill label={`Duplicate rate: ${(latestDupRate * 100).toFixed(1)}%`} tone="neutral" />
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead>
              <tr className="bg-[var(--ab-table-head)] text-[var(--ab-ink-muted)] text-[11px] font-semibold">
                <th className="py-2 px-3 rounded-l-[4px] text-[var(--ab-ink)]">Job type</th>
                <th className="py-2 px-3">Trigger</th>
                <th className="py-2 px-3">Status</th>
                <th className="py-2 px-3">Processed / Written</th>
                <th className="py-2 px-3">Duplicates merged</th>
                <th className="py-2 px-3 rounded-r-[4px]">Finished (IST)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ab-border)]">
              {jobRuns.map((run) => (
                <tr key={run.id}>
                  <td className="py-2.5 px-3 font-semibold text-[var(--ab-ink)]">{run.job_type}</td>
                  <td className="py-2.5 px-3 text-[var(--ab-ink-muted)]">{run.trigger_source}</td>
                  <td className="py-2.5 px-3">
                    <StatusPill
                      label={run.status}
                      tone={
                        run.status === 'succeeded'
                          ? 'positive'
                          : run.status === 'deferred' || run.status === 'partial'
                            ? 'review'
                            : 'critical'
                      }
                    />
                  </td>
                  <td className="py-2.5 px-3 text-[var(--ab-ink)]">
                    {run.items_processed} / {run.items_written}
                  </td>
                  <td className="py-2.5 px-3 text-[var(--ab-ink-muted)]">{run.duplicates_merged}</td>
                  <td className="py-2.5 px-3 text-[var(--ab-ink-muted)]">{formatIstDateTime(run.finished_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
