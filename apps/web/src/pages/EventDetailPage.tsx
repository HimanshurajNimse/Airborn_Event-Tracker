import type { FeedbackSignal } from '@airborn/shared';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  EvidenceClassBadge,
  ForecastBadge,
  NeedsVerificationBadge,
  PriorityBadge,
  StatusPill,
} from '../components/Badges';
import { apiFetch, formatIstDate, formatIstDateTime, formatLabel, type ApiUser, type ScoredEvent } from '../lib/api';

const FEEDBACK_OPTIONS: Array<{ signal: FeedbackSignal; label: string }> = [
  { signal: 'high_priority', label: 'High priority' },
  { signal: 'interested', label: 'Interested' },
  { signal: 'already_known', label: 'Already known' },
  { signal: 'not_relevant', label: 'Not relevant' },
  { signal: 'bad_data', label: 'Bad data' },
];

function parseSponsorsJson(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((s) => String(s).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

interface EventDetailResponse {
  event: ScoredEvent;
  sources: Array<{
    id: string;
    source_url: string;
    retrieval_method: string;
    content_hash: string;
    field_provenance_json: string;
    fetched_at: string;
  }>;
  cluster: {
    id: string;
    duplicate_count: number;
    conflict_fields_json: string;
  } | null;
}

function ScoreBar({
  label,
  value,
  max = 100,
}: {
  label: string;
  value: number;
  max?: number;
}) {
  const pct = Math.max(4, Math.min(100, Math.round((value / max) * 100)));
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[12px] leading-[17px]">
        <span className="font-semibold text-[var(--ab-ink)]">{label}</span>
        <span className="text-[var(--ab-ink-muted)]">
          {value} / {max}
        </span>
      </div>
      <div className="w-full h-[5px] bg-[var(--ab-track)] rounded-[3px] overflow-hidden">
        <div className="h-full bg-[var(--ab-accent)] rounded-[3px]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function EventDetailPage({ user }: { user: ApiUser }) {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<EventDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [oppBusyId, setOppBusyId] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const canAct = user.role === 'planner' || user.role === 'admin';

  async function loadDetail() {
    if (!id) return;
    const res = await apiFetch<EventDetailResponse>(`/api/v1/events/${id}`);
    setData(res);
  }

  useEffect(() => {
    if (!id) return;
    loadDetail().catch((e: Error) => setError(e.message));
  }, [id]);

  async function submitFeedback(signal: FeedbackSignal) {
    if (!id) return;
    setFeedbackBusy(true);
    setActionMsg(null);
    setError(null);
    try {
      const res = await apiFetch<{ event: ScoredEvent | null }>(`/api/v1/events/${id}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ signal, reason: reason.trim() || undefined }),
      });
      setReason('');
      if (res.event && data) {
        setData({ ...data, event: res.event });
      } else {
        await loadDetail();
      }
      setActionMsg(`Recorded "${formatLabel(signal)}" feedback — Fit score recalculated via Bayesian shrinkage.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save feedback');
    } finally {
      setFeedbackBusy(false);
    }
  }

  async function updateOpportunityStatus(oppId: string, verification_status: 'verified' | 'rejected') {
    setOppBusyId(oppId);
    setActionMsg(null);
    setError(null);
    try {
      await apiFetch(`/api/v1/sponsorship/${oppId}`, {
        method: 'PATCH',
        body: JSON.stringify({ verification_status }),
      });
      await loadDetail();
      setActionMsg(`Sponsorship evidence marked ${verification_status} and score refreshed.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update evidence status');
    } finally {
      setOppBusyId(null);
    }
  }

  async function addToPipeline() {
    if (!id) return;
    setActionMsg(null);
    setError(null);
    try {
      await apiFetch('/api/v1/pipeline', {
        method: 'POST',
        body: JSON.stringify({ event_id: id, stage: 'identified' }),
      });
      setActionMsg('Added event to Sponsorship Pipeline (stage: Identified). Open Pipeline to draft pitches or log outreach.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add to pipeline');
    }
  }

  async function verifyFromOfficialWebsite() {
    if (!id) return;
    setVerifyBusy(true);
    setActionMsg(null);
    setError(null);
    try {
      const res = await apiFetch<
        EventDetailResponse & {
          verification: { status: string; verification_status: string; outcome: string };
        }
      >(`/api/v1/events/${id}/verify-internet`, { method: 'POST' });
      if (res.event) {
        setData({ event: res.event, sources: res.sources ?? [], cluster: res.cluster ?? null });
      } else {
        await loadDetail();
      }
      setActionMsg(
        `Internet verification complete: status="${res.verification.status}", verification="${res.verification.verification_status}" (${res.verification.outcome}).`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Internet verification failed');
    } finally {
      setVerifyBusy(false);
    }
  }

  if (error) {
    return (
      <div className="rounded-[8px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] p-4 text-[13px] text-[var(--ab-badge-crit-text)]">
        {error}
      </div>
    );
  }
  if (!data) {
    return <div className="text-[13px] text-[var(--ab-ink-muted)]">Loading event profile…</div>;
  }

  const { event: ev, sources, cluster } = data;
  const conflicts = cluster?.conflict_fields_json
    ? (JSON.parse(cluster.conflict_fields_json) as Record<string, string[]>)
    : {};
  let primaryProvenance: Record<string, string> = {};
  try {
    if (sources[0]?.field_provenance_json) {
      primaryProvenance = JSON.parse(sources[0].field_provenance_json) as Record<string, string>;
    }
  } catch {
    primaryProvenance = {};
  }
  const startDisplay = !ev.start_at_utc
    ? 'Date not announced on official source'
    : primaryProvenance.start_time_explicit === 'false'
      ? `${formatIstDate(ev.start_at_utc)} (time not published)`
      : formatIstDateTime(ev.start_at_utc);

  // PRD Section 13.7: wa.me click-to-chat ONLY when public business phone comes from a permitted source
  const canWhatsApp = ev.organizer?.public_business_phone && ev.organizer.phone_permitted_whatsapp === 1;
  const waNumber = ev.organizer?.public_business_phone?.replace(/[^\d]/g, '') ?? '';
  const waDraft = encodeURIComponent(
    `Hello ${ev.organizer?.name ?? 'Team'}, reaching out from AIRBORN regarding official sports apparel / partnership opportunities for ${ev.title} (${ev.city}). Could you share the current partnership deck?`,
  );

  return (
    <div className="space-y-[18px]">
      {/* Profile Heading & Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-[4px]">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/events"
              className="text-[10px] font-semibold leading-[14px] tracking-[1.7px] text-[var(--ab-ink-muted)] hover:text-[var(--ab-ink)] uppercase"
            >
              ← DISCOVER EVENTS &nbsp;/&nbsp; EVENT PROFILE
            </Link>
            {ev.status === 'completed' && <StatusPill label="Completed (past edition)" tone="neutral" />}
            {ev.status !== 'completed' && ev.verification_status === 'verified' && !ev.is_conflicting && (
              <StatusPill label="Verified on official site" tone="positive" />
            )}
            {ev.status === 'forecast_inferred' && <ForecastBadge />}
            {(ev.score.needs_verification || ev.is_conflicting) && (
              <NeedsVerificationBadge label={ev.is_conflicting ? 'Conflicting sources' : 'Needs verification'} />
            )}
          </div>
          <h1 className="font-display text-[32px] sm:text-[40px] font-bold leading-[1.18] tracking-[-0.8px] text-[var(--ab-ink)]">
            {ev.title}
          </h1>
          <p className="text-[14px] leading-[19px] text-[var(--ab-ink-muted)]">
            {formatIstDate(ev.start_at_utc)} &nbsp;·&nbsp; {ev.city}, Maharashtra &nbsp;·&nbsp;{' '}
            {ev.categories.join(', ')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canAct && (
            <button
              type="button"
              onClick={addToPipeline}
              className="inline-flex items-center rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-[14px] py-[10px] text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] transition cursor-pointer"
            >
              + Add to pipeline
            </button>
          )}
          {canAct && (
            <button
              type="button"
              disabled={verifyBusy}
              onClick={verifyFromOfficialWebsite}
              className="inline-flex items-center rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-[14px] py-[10px] text-[12px] font-semibold text-[var(--ab-ink)] hover:bg-[var(--ab-surface-subtle)] disabled:opacity-50 transition cursor-pointer"
            >
              {verifyBusy ? 'Verifying…' : 'Verify on official site ↻'}
            </button>
          )}
          <a
            href={ev.primary_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-[14px] py-[10px] text-[12px] font-semibold text-[var(--ab-ink)] hover:bg-[var(--ab-surface-subtle)] transition"
          >
            Source page &nbsp;↗
          </a>
          {canWhatsApp && (
            <a
              href={`https://wa.me/${waNumber}?text=${waDraft}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-[14px] py-[10px] text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] transition"
            >
              Contact on WhatsApp &nbsp;↗
            </a>
          )}
        </div>
      </div>

      {/* Multi-Source Conflict Banner */}
      {Object.keys(conflicts).length > 0 && (
        <div className="rounded-[8px] border border-[var(--ab-alert-rev-border)] bg-[var(--ab-badge-rev-bg)] p-4 space-y-1.5">
          <div className="text-[13px] font-semibold text-[var(--ab-ink)]">
            Multi-Source Field Conflict Detected (Both Sources Preserved)
          </div>
          {Object.entries(conflicts).map(([field, values]) => (
            <div key={field} className="text-[12px] text-[var(--ab-badge-rev-text)]">
              <span className="font-semibold text-[var(--ab-ink)]">{field}:</span> {values.join('  vs.  ')}
            </div>
          ))}
        </div>
      )}

      {/* Event Summary + AIRBORN Fit Score Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-[14px] items-start">
        {/* Left: Editorial Highlight & Snapshot */}
        <div className="lg:col-span-8 bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] overflow-hidden">
          <div className="h-[250px] sm:h-[270px] w-full relative overflow-hidden bg-[#252923]">
            <img
              src="/assets/photo-event-hero.png"
              alt="AIRBORN trail running photography"
              className="w-full h-full object-cover object-[center_18%]"
            />
          </div>
          <div className="px-[19px] py-[16px] space-y-[8px]">
            <p className="text-[10px] font-semibold leading-[14px] tracking-[1.7px] text-[var(--ab-ink-muted)] uppercase">
              EVENT SNAPSHOT
            </p>
            <h2 className="font-display text-[19px] font-bold leading-[26px] tracking-[-0.38px] text-[var(--ab-ink)]">
              {ev.venue_name ? `${ev.venue_name} · ${ev.city}` : `${ev.city} endurance & community slate`}
            </h2>
            <p className="text-[13px] leading-[19px] text-[var(--ab-ink-muted)]">
              {ev.description_extract ?? 'No description excerpt published on source page yet.'}
            </p>
            <p className="text-[10px] text-[var(--ab-ink-faint)] pt-1">AIRBORN editorial photography · not event coverage</p>
          </div>
        </div>

        {/* Right: AIRBORN Fit Score Breakdown */}
        <div className="lg:col-span-4 bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[18px] space-y-[11px]">
          <p className="text-[10px] font-semibold leading-[14px] tracking-[1.7px] text-[var(--ab-ink-muted)] uppercase">
            AIRBORN FIT SCORE
          </p>
          <div className="flex items-center justify-between gap-2">
            <p className="font-display text-[38px] font-bold leading-[48px] tracking-[-0.76px] text-[var(--ab-ink)]">
              {ev.score.overall_score} / 100
            </p>
            <PriorityBadge band={ev.score.priority_band} />
          </div>
          <p className="text-[11px] leading-[15px] text-[var(--ab-ink-muted)]">
            Overall = 0.6 × Relevance ({ev.score.relevance_score}) + 0.4 × Sponsorship ({ev.score.sponsorship_score}) ·{' '}
            {ev.score.scoring_version}
          </p>

          <div className="space-y-3 pt-1">
            <ScoreBar label="Relevance R (Brand & city fit)" value={ev.score.relevance_score} max={100} />
            <ScoreBar label="Sponsorship opportunity S" value={ev.score.sponsorship_score} max={100} />
            <ScoreBar label="Event quality Q" value={ev.score.quality_score} max={100} />
            <ScoreBar label="Source confidence C" value={ev.score.confidence_score} max={100} />
          </div>

          <div className="border-t border-[var(--ab-border)] pt-3 space-y-1.5 text-[11px]">
            {ev.score.breakdown.positive_signals.map((s) => (
              <div key={s} className="text-[var(--ab-badge-pos-text)] font-medium">
                + {s}
              </div>
            ))}
            {ev.score.breakdown.negative_signals.map((s) => (
              <div key={s} className="text-[var(--ab-badge-rev-text)] font-medium">
                − {s}
              </div>
            ))}
            {ev.score.breakdown.missing_information.map((m) => (
              <div key={m} className="text-[var(--ab-ink-muted)]">
                ? Missing: {m}
              </div>
            ))}
          </div>
        </div>
      </div>

      {actionMsg && (
        <div className="rounded-[8px] border border-[var(--ab-alert-ok-border)] bg-[var(--ab-badge-pos-bg)] px-4 py-2.5 text-[12px] font-medium text-[var(--ab-badge-pos-text)]">
          {actionMsg}
        </div>
      )}

      {/* Planner Feedback & Bayesian Shrinkage Bar */}
      <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[16px] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-[17px] font-bold text-[var(--ab-ink)]">Planner feedback &amp; learning</h2>
            <p className="text-[11px] text-[var(--ab-ink-muted)]">
              Signals gently shift Relevance R using Bayesian shrinkage (k=5, 90-day decay). A single rejection never hides a category.
            </p>
          </div>
          {ev.feedback_summary?.latest_signal && (
            <StatusPill
              label={`Latest: ${formatLabel(ev.feedback_summary.latest_signal)}`}
              tone={
                ev.feedback_summary.latest_signal === 'high_priority' || ev.feedback_summary.latest_signal === 'interested'
                  ? 'positive'
                  : ev.feedback_summary.latest_signal === 'not_relevant' || ev.feedback_summary.latest_signal === 'bad_data'
                    ? 'critical'
                    : 'neutral'
              }
            />
          )}
        </div>

        {canAct ? (
          <div className="flex flex-col lg:flex-row gap-2.5 items-stretch lg:items-center">
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Optional note for the team (e.g., strong apparel fit, wrong city audience)…"
              className="flex-1 rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
            />
            <div className="flex flex-wrap gap-1.5">
              {FEEDBACK_OPTIONS.map((opt) => (
                <button
                  key={opt.signal}
                  type="button"
                  disabled={feedbackBusy}
                  onClick={() => submitFeedback(opt.signal)}
                  className="rounded-[5px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] hover:border-[var(--ab-accent)] hover:bg-[var(--ab-surface-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ab-ink)] disabled:opacity-50 transition cursor-pointer"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-[12px] text-[var(--ab-ink-muted)]">
            Signed in as <strong>{user.role}</strong>. Planner or Admin role required to record scoring feedback.
          </p>
        )}

        {ev.feedback_summary && ev.feedback_summary.recent.length > 0 && (
          <div className="pt-2 border-t border-[var(--ab-border)] flex flex-wrap gap-2 text-[11px]">
            {ev.feedback_summary.recent.map((fb) => (
              <span
                key={fb.id}
                className="inline-flex items-center gap-1 rounded-[4px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] px-2 py-1 text-[var(--ab-ink-muted)]"
              >
                <strong className="text-[var(--ab-ink)]">{formatLabel(fb.signal)}</strong>
                {fb.reason ? `· ${fb.reason}` : ''}
                <span className="text-[var(--ab-ink-faint)]">({formatIstDate(fb.created_at)})</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Event Details & Evidence Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-[14px] items-start">
        {/* Left: Structured Event Details */}
        <div className="lg:col-span-6 bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[9px]">
          <h2 className="font-display text-[19px] font-bold leading-[26px] tracking-[-0.38px] text-[var(--ab-ink)]">
            Event details
          </h2>
          <div className="divide-y divide-[var(--ab-border)] text-[12px] leading-[17px]">
            <div className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-[var(--ab-ink-muted)]">City & Venue</span>
              <span className="font-semibold text-[var(--ab-ink)] text-right">
                {ev.city} · {ev.venue_name ?? 'Unspecified (null)'}
              </span>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-[var(--ab-ink-muted)]">Start (IST)</span>
              <div className="text-right">
                <div className="font-semibold text-[var(--ab-ink)]">{startDisplay}</div>
                {primaryProvenance.start_at_utc && (
                  <div className="text-[10px] text-[var(--ab-ink-faint)]">
                    Provenance: {primaryProvenance.start_at_utc}
                  </div>
                )}
              </div>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-[var(--ab-ink-muted)]">Registration deadline</span>
              <span className="font-semibold text-[var(--ab-ink)]">{formatIstDateTime(ev.registration_deadline_utc)}</span>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-[var(--ab-ink-muted)]">Disciplines</span>
              <span className="font-semibold text-[var(--ab-ink)]">{ev.categories.join(', ')}</span>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-[var(--ab-ink-muted)]">Organizer</span>
              <span className="font-semibold text-[var(--ab-ink)]">{ev.organizer?.name ?? 'Unspecified (null)'}</span>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-[var(--ab-ink-muted)]">Public business contact</span>
              <span className="font-semibold text-[var(--ab-ink)]">
                {ev.organizer?.public_business_email ?? ev.organizer?.public_business_phone ?? 'None published'}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Sponsorship Evidence & Source Provenance */}
        <div className="lg:col-span-6 bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[12px]">
          <div>
            <h2 className="font-display text-[19px] font-bold leading-[26px] tracking-[-0.38px] text-[var(--ab-ink)]">
              Evidence & provenance
            </h2>
            <p className="text-[11px] text-[var(--ab-ink-muted)]">
              Every sponsorship claim maps to an extracted record; bare keywords are never treated as proof.
            </p>
          </div>

          {ev.opportunities.length === 0 ? (
            <div className="rounded-[6px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] p-3.5 space-y-1.5">
              <EvidenceClassBadge evidenceClass="no_information" />
              <p className="text-[12px] text-[var(--ab-ink-muted)]">
                No explicit sponsorship tier or historical partner evidence extracted from current sources yet.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {ev.opportunities.map((opp) => {
                const histSponsors = parseSponsorsJson(opp.historical_sponsors_json);
                return (
                  <div
                    key={opp.id}
                    className="rounded-[6px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-[var(--ab-ink)]">
                        {formatLabel(opp.opportunity_type)}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <EvidenceClassBadge evidenceClass={opp.evidence_class} />
                        <StatusPill
                          label={formatLabel(opp.verification_status)}
                          tone={
                            opp.verification_status === 'verified'
                              ? 'positive'
                              : opp.verification_status === 'rejected'
                                ? 'critical'
                                : 'review'
                          }
                        />
                      </div>
                    </div>
                    <p className="text-[12px] leading-[18px] text-[var(--ab-ink)]">“{opp.evidence_text}”</p>
                    {histSponsors.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {histSponsors.map((sp) => (
                          <span
                            key={sp}
                            className="inline-flex items-center px-1.5 py-0.5 rounded-[4px] bg-[var(--ab-surface)] border border-[var(--ab-border)] text-[10px] text-[var(--ab-ink-muted)]"
                          >
                            Historical: {sp}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ab-ink-muted)]">
                      <span>Confidence: {opp.confidence}%</span>
                      <div className="flex items-center gap-2">
                        {canAct && opp.verification_status !== 'verified' && (
                          <button
                            type="button"
                            disabled={oppBusyId === opp.id}
                            onClick={() => updateOpportunityStatus(opp.id, 'verified')}
                            className="rounded-[4px] border border-[var(--ab-alert-ok-border)] bg-[var(--ab-badge-pos-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ab-badge-pos-text)] hover:opacity-85 disabled:opacity-50 cursor-pointer"
                          >
                            Verify
                          </button>
                        )}
                        {canAct && opp.verification_status !== 'rejected' && (
                          <button
                            type="button"
                            disabled={oppBusyId === opp.id}
                            onClick={() => updateOpportunityStatus(opp.id, 'rejected')}
                            className="rounded-[4px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ab-badge-crit-text)] hover:opacity-85 disabled:opacity-50 cursor-pointer"
                          >
                            Reject
                          </button>
                        )}
                        <a
                          href={opp.source_url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold text-[var(--ab-ink)] hover:underline"
                        >
                          Evidence source ↗
                        </a>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="border-t border-[var(--ab-border)] pt-3 space-y-1.5">
            <p className="text-[11px] font-semibold text-[var(--ab-ink)]">
              Source Provenance ({sources.length})
            </p>
            {sources.map((src, idx) => (
              <div key={src.id} className="flex items-center justify-between gap-2 text-[12px] text-[var(--ab-ink-muted)]">
                <a
                  href={src.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="truncate hover:text-[var(--ab-ink)] hover:underline"
                >
                  [{idx + 1}] {src.source_url}
                </a>
                <span className="text-[11px] shrink-0">
                  {src.retrieval_method} · {formatIstDateTime(src.fetched_at)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
