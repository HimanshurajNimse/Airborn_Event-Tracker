import { useEffect, useState } from 'react';
import { apiFetch, formatIstDate, formatIstDateTime, type ApiUser } from '../lib/api';

interface TelegramStatusRes {
  telegram_enabled: boolean;
  link: {
    id: string | null;
    is_active: boolean;
    telegram_username: string | null;
    linked_at: string | null;
    link_code_expires_at: string | null;
    alert_prefs: {
      p1_events: boolean;
      deadlines: boolean;
      overdue_pipeline: boolean;
      forecasts: boolean;
      weekly_digest: boolean;
      system_health: boolean;
    };
  };
  notifications: Array<{
    id: string;
    alert_type: string;
    severity: string;
    title: string;
    body: string;
    channel: string;
    created_at: string;
  }>;
}

interface CalendarTokenRow {
  id: string;
  token_preview: string;
  filter_prefs: { interested?: boolean; deadlines?: boolean; pipeline_actions?: boolean };
  last_accessed_at: string | null;
  created_at: string;
}

interface EventSeriesRow {
  id: string;
  series_name: string;
  city: string;
  typical_month: number | null;
  edition_count: number;
  forecast_next_start_utc: string | null;
  forecast_reg_open_utc: string | null;
  forecast_confidence: 'low' | 'medium' | 'high' | null;
  organizer_name: string | null;
}

const MONTH_NAMES = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function DistributionsPanel({ user }: { user: ApiUser }) {
  const canPlan = user.role === 'admin' || user.role === 'planner';

  const [tg, setTg] = useState<TelegramStatusRes | null>(null);
  const [generatedCode, setGeneratedCode] = useState<{ code: string; instruction: string } | null>(null);

  const [tokens, setTokens] = useState<CalendarTokenRow[]>([]);
  const [newFeedUrl, setNewFeedUrl] = useState<string | null>(null);
  const [calPrefs, setCalPrefs] = useState({ interested: true, deadlines: true, pipeline_actions: true });

  const [series, setSeries] = useState<EventSeriesRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function loadAll() {
    try {
      const [tgRes, calRes, fcRes] = await Promise.all([
        apiFetch<TelegramStatusRes>('/api/v1/telegram/status'),
        apiFetch<{ tokens: CalendarTokenRow[] }>('/api/v1/calendar/tokens'),
        apiFetch<{ series: EventSeriesRow[] }>('/api/v1/forecasts'),
      ]);
      setTg(tgRes);
      setTokens(calRes.tokens);
      setSeries(fcRes.series);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load distribution channels');
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleGenerateLinkCode() {
    setErr(null);
    setMsg(null);
    try {
      const res = await apiFetch<{ link_code: string; instruction: string }>('/api/v1/telegram/link-code', {
        method: 'POST',
      });
      setGeneratedCode({ code: res.link_code, instruction: res.instruction });
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not generate Telegram code');
    }
  }

  async function handleToggleAlertPref(key: keyof TelegramStatusRes['link']['alert_prefs']) {
    if (!tg) return;
    const nextPrefs = { ...tg.link.alert_prefs, [key]: !tg.link.alert_prefs[key] };
    setTg({ ...tg, link: { ...tg.link, alert_prefs: nextPrefs } });
    try {
      await apiFetch('/api/v1/telegram/prefs', { method: 'PATCH', body: JSON.stringify(nextPrefs) });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to update alert preferences');
    }
  }

  async function handleSendTestAlert() {
    setErr(null);
    setMsg(null);
    try {
      const res = await apiFetch<{ delivered_via: string }>('/api/v1/telegram/test', { method: 'POST' });
      setMsg(`Alert test recorded via ${res.delivered_via}.`);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Test alert failed');
    }
  }

  async function handleRevokeTelegram() {
    await apiFetch('/api/v1/telegram/link', { method: 'DELETE' });
    setGeneratedCode(null);
    setMsg('Revoked Telegram link.');
    await loadAll();
  }

  async function handleCreateCalendarToken() {
    setErr(null);
    setMsg(null);
    try {
      const res = await apiFetch<{ feed_url: string }>('/api/v1/calendar/tokens', {
        method: 'POST',
        body: JSON.stringify({ filter_prefs: calPrefs }),
      });
      setNewFeedUrl(res.feed_url);
      setMsg('Created revocable .ics calendar feed URL (copy it now — the raw token is shown once).');
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to create calendar token');
    }
  }

  async function handleRevokeCalendarToken(id: string) {
    await apiFetch(`/api/v1/calendar/tokens/${id}`, { method: 'DELETE' });
    setMsg('Revoked .ics calendar feed token.');
    await loadAll();
  }

  async function handleRefreshForecasts() {
    setErr(null);
    setMsg(null);
    try {
      const res = await apiFetch<{ series_upserted: number; forecast_events_created: number }>(
        '/api/v1/forecasts/refresh',
        { method: 'POST' },
      );
      setMsg(
        `Refreshed recurring series (${res.series_upserted} series analyzed, ${res.forecast_events_created} new Forecast (inferred) events added).`,
      );
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Forecast refresh failed');
    }
  }

  return (
    <div className="space-y-5">
      {msg && (
        <div className="rounded-[8px] border border-[var(--ab-alert-ok-border)] bg-[var(--ab-badge-pos-bg)] px-4 py-2.5 text-[12px] font-medium text-[var(--ab-badge-pos-text)]">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-[8px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] px-4 py-2.5 text-[12px] font-medium text-[var(--ab-badge-crit-text)]">
          {err}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Free Telegram Bot Alerts */}
        <section className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-[19px] font-bold text-[var(--ab-ink)]">Telegram bot alerts</h2>
              <p className="text-[12px] text-[var(--ab-ink-muted)]">
                Zero-cost instant P1 event alerts, registration deadlines, and overdue pipeline nudges.
              </p>
            </div>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[var(--ab-ink-secondary)]">
              {tg?.link.is_active ? `Linked (@${tg.link.telegram_username || 'chat'})` : 'Not linked'}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleGenerateLinkCode}
              className="px-3.5 py-1.5 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[12px] font-semibold cursor-pointer"
            >
              Generate 15m link code
            </button>
            {canPlan && (
              <button
                type="button"
                onClick={handleSendTestAlert}
                className="px-3.5 py-1.5 rounded-[5px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] text-[12px] font-semibold text-[var(--ab-ink)] cursor-pointer"
              >
                Send test alert
              </button>
            )}
            {tg?.link.is_active && (
              <button
                type="button"
                onClick={handleRevokeTelegram}
                className="px-3 py-1.5 rounded-[5px] text-[12px] text-red-700 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
              >
                Unlink
              </button>
            )}
          </div>

          {generatedCode && (
            <div className="p-3 rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[12px] space-y-1">
              <p className="font-semibold text-[var(--ab-ink)]">
                One-time code: <span className="font-mono text-[var(--ab-accent-text)]">{generatedCode.code}</span>
              </p>
              <p className="text-[var(--ab-ink-muted)]">{generatedCode.instruction}</p>
            </div>
          )}

          {tg && (
            <div className="grid grid-cols-2 gap-2 pt-1 text-[12px]">
              {(
                [
                  ['p1_events', 'P1 high-fit events'],
                  ['deadlines', 'Registration deadlines'],
                  ['overdue_pipeline', 'Overdue pipeline actions'],
                  ['forecasts', 'Recurring forecasts'],
                  ['weekly_digest', 'Monday weekly digest'],
                  ['system_health', 'Crawler health alerts'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center gap-2 text-[var(--ab-ink-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tg.link.alert_prefs[key]}
                    onChange={() => handleToggleAlertPref(key)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          )}
        </section>

        {/* 2. Revocable .ics Calendar Feeds */}
        <section className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-5 space-y-4">
          <div>
            <h2 className="font-display text-[19px] font-bold text-[var(--ab-ink)]">Revocable .ics calendar feeds</h2>
            <p className="text-[12px] text-[var(--ab-ink-muted)]">
              Subscribe in Google Calendar, Apple Calendar, or Outlook. Tokens can be rotated or revoked anytime.
            </p>
          </div>

          <div className="flex flex-wrap gap-3 text-[12px] text-[var(--ab-ink-secondary)]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={calPrefs.interested}
                onChange={(e) => setCalPrefs({ ...calPrefs, interested: e.target.checked })}
              />
              Upcoming &amp; forecasts
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={calPrefs.deadlines}
                onChange={(e) => setCalPrefs({ ...calPrefs, deadlines: e.target.checked })}
              />
              Reg deadlines
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={calPrefs.pipeline_actions}
                onChange={(e) => setCalPrefs({ ...calPrefs, pipeline_actions: e.target.checked })}
              />
              Pipeline follow-ups
            </label>
          </div>

          <button
            type="button"
            onClick={handleCreateCalendarToken}
            className="px-3.5 py-1.5 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[12px] font-semibold cursor-pointer"
          >
            + Create .ics subscription URL
          </button>

          {newFeedUrl && (
            <div className="p-3 rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] space-y-1.5">
              <p className="text-[11px] font-semibold text-[var(--ab-ink)]">New feed URL (shown once):</p>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={newFeedUrl}
                  className="flex-1 text-[11px] font-mono px-2 py-1 rounded bg-[var(--ab-surface)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                />
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(newFeedUrl)}
                  className="px-2.5 py-1 rounded text-[11px] font-semibold border border-[var(--ab-border-control)] bg-[var(--ab-surface)] cursor-pointer"
                >
                  Copy
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {tokens.length === 0 ? (
              <p className="text-[12px] text-[var(--ab-ink-muted)]">No active calendar feed tokens.</p>
            ) : (
              tokens.map((tok) => (
                <div
                  key={tok.id}
                  className="flex items-center justify-between gap-2 text-[12px] p-2.5 rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)]"
                >
                  <div>
                    <span className="font-mono font-semibold text-[var(--ab-ink)]">{tok.token_preview}</span>
                    <span className="ml-2 text-[11px] text-[var(--ab-ink-muted)]">
                      Created {formatIstDate(tok.created_at)}
                      {tok.last_accessed_at ? ` · Last synced ${formatIstDateTime(tok.last_accessed_at)}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRevokeCalendarToken(tok.id)}
                    className="text-[11px] font-semibold text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                  >
                    Revoke
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* 3. Recurring Event Forecasts (Inferred) */}
      <section className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[19px] font-bold text-[var(--ab-ink)]">
              Recurring event forecasts (inferred)
            </h2>
            <p className="text-[12px] text-[var(--ab-ink-muted)]">
              Predicts upcoming annual windows from historical editions without ever fabricating confirmed dates.
            </p>
          </div>
          {canPlan && (
            <button
              type="button"
              onClick={handleRefreshForecasts}
              className="px-3.5 py-1.5 rounded-[5px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] text-[12px] font-semibold text-[var(--ab-ink)] hover:border-[var(--ab-accent)] cursor-pointer"
            >
              ↻ Refresh forecasts
            </button>
          )}
        </div>

        {series.length === 0 ? (
          <p className="text-[12px] text-[var(--ab-ink-muted)]">
            No recurring series forecasted yet. Click &ldquo;Refresh forecasts&rdquo; to analyze historical editions.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px] border-collapse">
              <thead>
                <tr className="border-b border-[var(--ab-border)] text-[11px] text-[var(--ab-ink-muted)] uppercase">
                  <th className="py-2 pr-3">Series</th>
                  <th className="py-2 pr-3">City</th>
                  <th className="py-2 pr-3">Typical month</th>
                  <th className="py-2 pr-3">Editions</th>
                  <th className="py-2 pr-3">Forecast window</th>
                  <th className="py-2">Confidence</th>
                </tr>
              </thead>
              <tbody>
                {series.map((s) => (
                  <tr key={s.id} className="border-b border-[var(--ab-border)] last:border-b-0">
                    <td className="py-2.5 pr-3 font-semibold text-[var(--ab-ink)]">{s.series_name}</td>
                    <td className="py-2.5 pr-3 text-[var(--ab-ink-secondary)]">{s.city}</td>
                    <td className="py-2.5 pr-3 text-[var(--ab-ink-secondary)]">
                      {s.typical_month ? MONTH_NAMES[s.typical_month] : '—'}
                    </td>
                    <td className="py-2.5 pr-3 text-[var(--ab-ink-secondary)]">{s.edition_count}</td>
                    <td className="py-2.5 pr-3 text-[var(--ab-ink)]">
                      {formatIstDate(s.forecast_next_start_utc)}
                    </td>
                    <td className="py-2.5">
                      <span className="uppercase text-[10px] font-semibold px-2 py-0.5 rounded bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[var(--ab-ink-secondary)]">
                        {s.forecast_confidence ?? 'low'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
