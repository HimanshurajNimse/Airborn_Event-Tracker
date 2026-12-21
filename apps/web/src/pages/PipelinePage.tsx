import {
  OUTREACH_CHANNELS,
  PIPELINE_STAGES,
  PITCH_TEMPLATES,
  type OutreachChannel,
  type PipelineStage,
  type PitchTemplateKey,
} from '@airborn/shared';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, formatIstDate, formatIstDateTime, formatLabel, type ApiUser, type ScoredEvent } from '../lib/api';

interface PipelineCard {
  id: string;
  event_id: string;
  opportunity_id: string | null;
  stage: PipelineStage;
  owner_user_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  next_action: string | null;
  next_action_due_utc: string | null;
  notes: string | null;
  event_title: string;
  event_city: string;
  event_start_at_utc: string | null;
  event_status: string;
  event_primary_url: string;
  opportunity_type: string | null;
  evidence_class: string | null;
  organizer_id: string | null;
  organizer_name: string | null;
  organizer_email: string | null;
  organizer_phone: string | null;
  organizer_whatsapp: boolean;
  outreach_count: number;
  pitch_count: number;
  is_overdue: boolean;
  updated_at: string;
}

interface TeamUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

interface OutreachRow {
  id: string;
  channel: OutreachChannel;
  summary: string;
  contacted_at: string;
  response_status: string;
  user_name: string | null;
}

interface PitchDraftRow {
  id: string;
  event_id: string;
  template_key: PitchTemplateKey;
  offer_summary: string;
  generated_body: string;
  is_ai_polished: boolean;
  sourced_stats: Array<{ fact: string; source_url: string }>;
  review_status: 'draft' | 'reviewed' | 'used';
  created_by_name?: string | null;
  reviewed_by_name?: string | null;
  updated_at: string;
}

const STAGE_LABELS: Record<PipelineStage, string> = {
  identified: 'Identified',
  researching: 'Researching',
  contacted: 'Contacted',
  in_talks: 'In talks',
  proposal_sent: 'Proposal sent',
  won: 'Won',
  lost: 'Lost',
  not_now: 'Not now',
};

export function PipelinePage({ user }: { user: ApiUser }) {
  const canEdit = user.role === 'admin' || user.role === 'planner';
  const [items, setItems] = useState<PipelineCard[]>([]);
  const [teamUsers, setTeamUsers] = useState<TeamUser[]>([]);
  const [availableEvents, setAvailableEvents] = useState<ScoredEvent[]>([]);
  const [overdueCount, setOverdueCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Add-to-pipeline form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [newEventId, setNewEventId] = useState('');
  const [newStage, setNewStage] = useState<PipelineStage>('identified');
  const [newNextAction, setNewNextAction] = useState('');
  const [newDueDate, setNewDueDate] = useState('');
  const [adding, setAdding] = useState(false);

  // Selected card inspector (Outreach + Pitch Drafts + Details)
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedCard = useMemo(() => items.find((i) => i.id === selectedId) ?? null, [items, selectedId]);
  const [inspectorTab, setInspectorTab] = useState<'details' | 'outreach' | 'pitches'>('details');

  const [editNextAction, setEditNextAction] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editOwnerId, setEditOwnerId] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingDetail, setSavingDetail] = useState(false);

  const [outreachRows, setOutreachRows] = useState<OutreachRow[]>([]);
  const [outreachChannel, setOutreachChannel] = useState<OutreachChannel>('email');
  const [outreachSummary, setOutreachSummary] = useState('');
  const [outreachStatus, setOutreachStatus] = useState<
    'awaiting_reply' | 'replied_positive' | 'replied_neutral' | 'declined' | 'follow_up_needed'
  >('awaiting_reply');

  const [pitches, setPitches] = useState<PitchDraftRow[]>([]);
  const [pitchTemplate, setPitchTemplate] = useState<PitchTemplateKey>('apparel_partner_intro');
  const [pitchOffer, setPitchOffer] = useState(
    'Official technical finisher jerseys + volunteer crew kits + race-day expo activation across Nashik/Mumbai/Pune.',
  );
  const [generatingPitch, setGeneratingPitch] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function loadPipeline() {
    setLoading(true);
    setError(null);
    try {
      const [pipRes, evRes] = await Promise.all([
        apiFetch<{ items: PipelineCard[]; overdue_count: number; team_users: TeamUser[] }>('/api/v1/pipeline'),
        apiFetch<{ events: ScoredEvent[] }>('/api/v1/events?limit=60'),
      ]);
      setItems(pipRes.items);
      setOverdueCount(pipRes.overdue_count);
      setTeamUsers(pipRes.team_users);
      setAvailableEvents(evRes.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sponsorship pipeline');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPipeline();
  }, []);

  useEffect(() => {
    if (!selectedCard) return;
    setEditNextAction(selectedCard.next_action ?? '');
    setEditDueDate(selectedCard.next_action_due_utc ? selectedCard.next_action_due_utc.slice(0, 10) : '');
    setEditOwnerId(selectedCard.owner_user_id ?? '');
    setEditNotes(selectedCard.notes ?? '');

    Promise.all([
      apiFetch<{ records: OutreachRow[] }>(`/api/v1/pipeline/${selectedCard.id}/outreach`),
      apiFetch<{ drafts: PitchDraftRow[] }>(`/api/v1/pitches?event_id=${encodeURIComponent(selectedCard.event_id)}`),
    ])
      .then(([oRes, pRes]) => {
        setOutreachRows(oRes.records);
        setPitches(pRes.drafts);
      })
      .catch(() => {});
  }, [selectedCard?.id]);

  async function handleCreateItem(e: React.FormEvent) {
    e.preventDefault();
    if (!newEventId) return;
    setAdding(true);
    setError(null);
    setBanner(null);
    try {
      await apiFetch('/api/v1/pipeline', {
        method: 'POST',
        body: JSON.stringify({
          event_id: newEventId,
          stage: newStage,
          next_action: newNextAction.trim() || null,
          next_action_due_utc: newDueDate ? new Date(`${newDueDate}T12:00:00+05:30`).toISOString() : null,
        }),
      });
      setBanner('Added event to sponsorship pipeline.');
      setShowAddForm(false);
      setNewEventId('');
      setNewNextAction('');
      setNewDueDate('');
      await loadPipeline();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add event to pipeline');
    } finally {
      setAdding(false);
    }
  }

  async function handleMoveStage(cardId: string, stage: PipelineStage) {
    setError(null);
    try {
      await apiFetch(`/api/v1/pipeline/${cardId}`, {
        method: 'PATCH',
        body: JSON.stringify({ stage }),
      });
      setItems((prev) => prev.map((it) => (it.id === cardId ? { ...it, stage } : it)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update stage');
    }
  }

  async function handleSaveDetails(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCard) return;
    setSavingDetail(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/pipeline/${selectedCard.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          owner_user_id: editOwnerId || null,
          next_action: editNextAction.trim() || null,
          next_action_due_utc: editDueDate ? new Date(`${editDueDate}T12:00:00+05:30`).toISOString() : null,
          notes: editNotes.trim() || null,
        }),
      });
      setBanner('Saved pipeline card details.');
      await loadPipeline();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save details');
    } finally {
      setSavingDetail(false);
    }
  }

  async function handleRemoveCard(cardId: string) {
    try {
      await apiFetch(`/api/v1/pipeline/${cardId}`, { method: 'DELETE' });
      setSelectedId(null);
      setBanner('Removed card from active pipeline.');
      await loadPipeline();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove card');
    }
  }

  async function handleLogOutreach(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCard || !outreachSummary.trim()) return;
    setError(null);
    try {
      await apiFetch('/api/v1/outreach', {
        method: 'POST',
        body: JSON.stringify({
          event_id: selectedCard.event_id,
          organizer_id: selectedCard.organizer_id,
          pipeline_item_id: selectedCard.id,
          channel: outreachChannel,
          summary: outreachSummary.trim(),
          response_status: outreachStatus,
        }),
      });
      setOutreachSummary('');
      const oRes = await apiFetch<{ records: OutreachRow[] }>(`/api/v1/pipeline/${selectedCard.id}/outreach`);
      setOutreachRows(oRes.records);
      await loadPipeline();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log outreach');
    }
  }

  async function handleGeneratePitch(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCard || !pitchOffer.trim()) return;
    setGeneratingPitch(true);
    setError(null);
    try {
      await apiFetch('/api/v1/pitches', {
        method: 'POST',
        body: JSON.stringify({
          event_id: selectedCard.event_id,
          organizer_id: selectedCard.organizer_id,
          pipeline_item_id: selectedCard.id,
          template_key: pitchTemplate,
          offer_summary: pitchOffer.trim(),
          use_ai_polish: false,
        }),
      });
      const pRes = await apiFetch<{ drafts: PitchDraftRow[] }>(
        `/api/v1/pitches?event_id=${encodeURIComponent(selectedCard.event_id)}`,
      );
      setPitches(pRes.drafts);
      setBanner('Generated grounded pitch draft from verified event facts (human review required before sending).');
      await loadPipeline();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate pitch draft');
    } finally {
      setGeneratingPitch(false);
    }
  }

  async function handleUpdatePitchStatus(draftId: string, reviewStatus: 'draft' | 'reviewed' | 'used') {
    try {
      await apiFetch(`/api/v1/pitches/${draftId}`, {
        method: 'PATCH',
        body: JSON.stringify({ review_status: reviewStatus }),
      });
      setPitches((prev) => prev.map((d) => (d.id === draftId ? { ...d, review_status: reviewStatus } : d)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update pitch status');
    }
  }

  const activeCount = items.filter((i) => !['won', 'lost', 'not_now'].includes(i.stage)).length;
  const wonCount = items.filter((i) => i.stage === 'won').length;
  const inTalksCount = items.filter((i) => i.stage === 'in_talks' || i.stage === 'proposal_sent').length;
  const trackedEventIds = new Set(items.map((i) => i.event_id));
  const untrackedEvents = availableEvents.filter((ev) => !trackedEventIds.has(ev.id));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-[11px] font-semibold tracking-[1.76px] text-[var(--ab-accent-text)]">
            PARTNERSHIPS &nbsp;/&nbsp; PIPELINE
          </p>
          <h1 className="font-['Manrope',sans-serif] text-[30px] leading-[36px] font-semibold tracking-[-0.6px] text-[var(--ab-ink)]">
            Sponsorship pipeline
          </h1>
          <p className="text-[13px] text-[var(--ab-ink-secondary)]">
            Move Maharashtra sponsorship targets from discovery to confirmation, log outreach, and review grounded pitch drafts.
          </p>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={() => setShowAddForm((s) => !s)}
            className="px-4 py-2 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[13px] font-semibold hover:opacity-90 transition cursor-pointer"
          >
            {showAddForm ? 'Close form' : '+ Add event to pipeline'}
          </button>
        )}
      </div>

      {banner && (
        <div className="bg-[var(--ab-pill-olive-bg)] border border-[var(--ab-border)] rounded-[5px] px-4 py-2.5 text-[12px] text-[var(--ab-pill-olive-text)]">
          {banner}
        </div>
      )}
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-[5px] px-4 py-2.5 text-[12px] text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-4">
          <p className="text-[11px] font-semibold tracking-[1.1px] text-[var(--ab-ink-muted)] uppercase">Active slate</p>
          <p className="mt-1 font-['Manrope',sans-serif] text-[26px] font-semibold text-[var(--ab-ink)]">{activeCount}</p>
        </div>
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-4">
          <p className="text-[11px] font-semibold tracking-[1.1px] text-[var(--ab-ink-muted)] uppercase">In talks / proposal</p>
          <p className="mt-1 font-['Manrope',sans-serif] text-[26px] font-semibold text-[var(--ab-ink)]">{inTalksCount}</p>
        </div>
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-4">
          <p className="text-[11px] font-semibold tracking-[1.1px] text-[var(--ab-ink-muted)] uppercase">Confirmed / won</p>
          <p className="mt-1 font-['Manrope',sans-serif] text-[26px] font-semibold text-[var(--ab-accent-text)]">{wonCount}</p>
        </div>
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-4">
          <p className="text-[11px] font-semibold tracking-[1.1px] text-[var(--ab-ink-muted)] uppercase">Overdue actions</p>
          <p
            className={`mt-1 font-['Manrope',sans-serif] text-[26px] font-semibold ${
              overdueCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--ab-ink)]'
            }`}
          >
            {overdueCount}
          </p>
        </div>
      </div>

      {/* Add-to-Pipeline Drawer */}
      {showAddForm && canEdit && (
        <form
          onSubmit={handleCreateItem}
          className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-5 space-y-4"
        >
          <h2 className="text-[14px] font-semibold text-[var(--ab-ink)]">Track an event in the partnership pipeline</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="md:col-span-2">
              <label className="block text-[11px] font-semibold text-[var(--ab-ink-muted)] mb-1">Event</label>
              <select
                required
                value={newEventId}
                onChange={(e) => setNewEventId(e.target.value)}
                className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
              >
                <option value="">Select an upcoming event…</option>
                {untrackedEvents.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.title} ({ev.city} · {formatIstDate(ev.start_at_utc)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--ab-ink-muted)] mb-1">Initial stage</label>
              <select
                value={newStage}
                onChange={(e) => setNewStage(e.target.value as PipelineStage)}
                className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
              >
                {PIPELINE_STAGES.map((st) => (
                  <option key={st} value={st}>
                    {STAGE_LABELS[st]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--ab-ink-muted)] mb-1">Next action due</label>
              <input
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={newNextAction}
              onChange={(e) => setNewNextAction(e.target.value)}
              placeholder="Next step (e.g., Request 2027 apparel partner prospectus)"
              className="flex-1 min-w-[240px] px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
            />
            <button
              type="submit"
              disabled={adding || !newEventId}
              className="px-4 py-2 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[13px] font-semibold disabled:opacity-50 cursor-pointer"
            >
              {adding ? 'Adding…' : 'Create pipeline card'}
            </button>
          </div>
        </form>
      )}

      {/* 8-Stage Kanban Board */}
      {loading ? (
        <div className="text-[13px] text-[var(--ab-ink-muted)] py-10">Loading sponsorship pipeline…</div>
      ) : (
        <div className="overflow-x-auto pb-3">
          <div className="grid grid-flow-col auto-cols-[260px] gap-3.5 min-w-max">
            {PIPELINE_STAGES.map((stage) => {
              const stageItems = items.filter((it) => it.stage === stage);
              return (
                <section
                  key={stage}
                  className="bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] rounded-[5px] p-3 flex flex-col gap-2.5 min-h-[320px]"
                >
                  <div className="flex items-center justify-between pb-1.5 border-b border-[var(--ab-border)]">
                    <h2 className="text-[12px] font-semibold text-[var(--ab-ink)]">{STAGE_LABELS[stage]}</h2>
                    <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--ab-surface)] text-[var(--ab-ink-muted)] border border-[var(--ab-border)]">
                      {stageItems.length}
                    </span>
                  </div>

                  {stageItems.length === 0 ? (
                    <p className="text-[11px] text-[var(--ab-ink-muted)] py-6 text-center">No cards</p>
                  ) : (
                    stageItems.map((card) => {
                      const active = selectedId === card.id;
                      return (
                        <div
                          key={card.id}
                          onClick={() => setSelectedId(card.id)}
                          className={`bg-[var(--ab-surface)] border rounded-[5px] p-3 space-y-2 cursor-pointer transition ${
                            active
                              ? 'border-[var(--ab-accent)] ring-1 ring-[var(--ab-accent)]'
                              : 'border-[var(--ab-border)] hover:border-[var(--ab-accent)]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-[13px] font-semibold text-[var(--ab-ink)] leading-snug">
                              {card.event_title}
                            </p>
                            {card.is_overdue && (
                              <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                Overdue
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-[var(--ab-ink-muted)]">
                            {card.event_city} · {formatIstDate(card.event_start_at_utc)}
                          </p>
                          {card.next_action && (
                            <p className="text-[11px] text-[var(--ab-ink-secondary)] line-clamp-2">
                              Next: {card.next_action}
                            </p>
                          )}
                          <div className="flex items-center justify-between text-[10px] text-[var(--ab-ink-muted)] pt-1 border-t border-[var(--ab-border)]">
                            <span>{card.owner_name ? card.owner_name.split(' ')[0] : 'Unassigned'}</span>
                            <span>
                              {card.outreach_count} logs · {card.pitch_count} drafts
                            </span>
                          </div>
                          {canEdit && (
                            <select
                              value={card.stage}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => handleMoveStage(card.id, e.target.value as PipelineStage)}
                              aria-label={`Move ${card.event_title} stage`}
                              className="w-full text-[11px] px-2 py-1 rounded bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                            >
                              {PIPELINE_STAGES.map((st) => (
                                <option key={st} value={st}>
                                  Move → {STAGE_LABELS[st]}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      );
                    })
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}

      {/* Selected Card Workspace: Details, Outreach Log, Human-Reviewed Pitch Drafts */}
      {selectedCard && (
        <section className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ab-border)] pb-3">
            <div>
              <p className="text-[11px] font-semibold tracking-[1.3px] text-[var(--ab-accent-text)] uppercase">
                {STAGE_LABELS[selectedCard.stage]} · {selectedCard.event_city}
              </p>
              <h2 className="font-['Manrope',sans-serif] text-[20px] font-semibold text-[var(--ab-ink)]">
                {selectedCard.event_title}
              </h2>
              <div className="flex flex-wrap gap-3 mt-1 text-[12px] text-[var(--ab-ink-muted)]">
                <Link to={`/events/${selectedCard.event_id}`} className="text-[var(--ab-accent-text)] hover:underline">
                  Open event profile ↗
                </Link>
                {selectedCard.organizer_email && (
                  <a href={`mailto:${selectedCard.organizer_email}`} className="hover:underline">
                    {selectedCard.organizer_email}
                  </a>
                )}
                {selectedCard.organizer_phone && selectedCard.organizer_whatsapp && (
                  <a
                    href={`https://wa.me/${selectedCard.organizer_phone.replace(/[^0-9]/g, '')}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-emerald-700 dark:text-emerald-400 hover:underline"
                  >
                    WhatsApp click-to-chat ↗
                  </a>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {(['details', 'outreach', 'pitches'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setInspectorTab(tab)}
                  className={`px-3 py-1.5 rounded-[5px] text-[12px] font-semibold cursor-pointer ${
                    inspectorTab === tab
                      ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)]'
                      : 'bg-[var(--ab-surface-subtle)] text-[var(--ab-ink-secondary)] border border-[var(--ab-border)]'
                  }`}
                >
                  {tab === 'details'
                    ? 'Deal details'
                    : tab === 'outreach'
                      ? `Outreach (${outreachRows.length})`
                      : `Pitch drafts (${pitches.length})`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="px-2.5 py-1.5 text-[12px] text-[var(--ab-ink-muted)] hover:text-[var(--ab-ink)] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>

          {inspectorTab === 'details' && (
            <form onSubmit={handleSaveDetails} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--ab-ink-muted)] mb-1">Owner</label>
                  <select
                    disabled={!canEdit}
                    value={editOwnerId}
                    onChange={(e) => setEditOwnerId(e.target.value)}
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  >
                    <option value="">Unassigned</option>
                    {teamUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--ab-ink-muted)] mb-1">Next action</label>
                  <input
                    disabled={!canEdit}
                    type="text"
                    value={editNextAction}
                    onChange={(e) => setEditNextAction(e.target.value)}
                    placeholder="e.g., Follow up on apparel tier pricing"
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--ab-ink-muted)] mb-1">Due date (IST)</label>
                  <input
                    disabled={!canEdit}
                    type="date"
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--ab-ink-muted)] mb-1">Internal notes</label>
                <textarea
                  disabled={!canEdit}
                  rows={3}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                />
              </div>
              {canEdit && (
                <div className="flex items-center justify-between pt-1">
                  <button
                    type="submit"
                    disabled={savingDetail}
                    className="px-4 py-2 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[12px] font-semibold cursor-pointer"
                  >
                    {savingDetail ? 'Saving…' : 'Save changes'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveCard(selectedCard.id)}
                    className="px-3 py-1.5 rounded-[5px] text-[12px] text-red-700 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                  >
                    Remove from pipeline
                  </button>
                </div>
              )}
            </form>
          )}

          {inspectorTab === 'outreach' && (
            <div className="space-y-4">
              {canEdit && (
                <form onSubmit={handleLogOutreach} className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-[var(--ab-surface-subtle)] p-3.5 rounded-[5px] border border-[var(--ab-border)]">
                  <select
                    value={outreachChannel}
                    onChange={(e) => setOutreachChannel(e.target.value as OutreachChannel)}
                    className="px-3 py-2 text-[12px] rounded-[5px] bg-[var(--ab-surface)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  >
                    {OUTREACH_CHANNELS.map((ch) => (
                      <option key={ch} value={ch}>
                        {formatLabel(ch)}
                      </option>
                    ))}
                  </select>
                  <select
                    value={outreachStatus}
                    onChange={(e) => setOutreachStatus(e.target.value as typeof outreachStatus)}
                    className="px-3 py-2 text-[12px] rounded-[5px] bg-[var(--ab-surface)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  >
                    <option value="awaiting_reply">Awaiting reply</option>
                    <option value="replied_positive">Replied positive</option>
                    <option value="replied_neutral">Replied neutral</option>
                    <option value="follow_up_needed">Follow-up needed</option>
                    <option value="declined">Declined</option>
                  </select>
                  <input
                    required
                    type="text"
                    value={outreachSummary}
                    onChange={(e) => setOutreachSummary(e.target.value)}
                    placeholder="Summary of email, WhatsApp, or call…"
                    className="md:col-span-2 px-3 py-2 text-[12px] rounded-[5px] bg-[var(--ab-surface)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                  <div className="md:col-span-4 flex justify-end">
                    <button
                      type="submit"
                      className="px-3.5 py-1.5 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[12px] font-semibold cursor-pointer"
                    >
                      Log manual outreach
                    </button>
                  </div>
                </form>
              )}

              {outreachRows.length === 0 ? (
                <p className="text-[12px] text-[var(--ab-ink-muted)]">No outreach logged for this event yet.</p>
              ) : (
                <div className="space-y-2">
                  {outreachRows.map((row) => (
                    <div
                      key={row.id}
                      className="p-3 rounded-[5px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] flex flex-wrap justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <p className="text-[12px] font-semibold text-[var(--ab-ink)]">
                          {formatLabel(row.channel)} · <span className="text-[var(--ab-accent-text)]">{formatLabel(row.response_status)}</span>
                        </p>
                        <p className="text-[12px] text-[var(--ab-ink-secondary)]">{row.summary}</p>
                      </div>
                      <p className="text-[11px] text-[var(--ab-ink-muted)]">
                        {row.user_name ?? 'Staff'} · {formatIstDateTime(row.contacted_at)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {inspectorTab === 'pitches' && (
            <div className="space-y-4">
              {canEdit && (
                <form onSubmit={handleGeneratePitch} className="space-y-3 bg-[var(--ab-surface-subtle)] p-4 rounded-[5px] border border-[var(--ab-border)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[13px] font-semibold text-[var(--ab-ink)]">
                      Generate grounded pitch draft (sourced facts only · never auto-sent)
                    </h3>
                    <select
                      value={pitchTemplate}
                      onChange={(e) => setPitchTemplate(e.target.value as PitchTemplateKey)}
                      className="px-3 py-1.5 text-[12px] rounded-[5px] bg-[var(--ab-surface)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                    >
                      {PITCH_TEMPLATES.map((tpl) => (
                        <option key={tpl} value={tpl}>
                          {formatLabel(tpl)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    required
                    rows={2}
                    value={pitchOffer}
                    onChange={(e) => setPitchOffer(e.target.value)}
                    placeholder="Describe Airborn's concrete sponsorship offer…"
                    className="w-full px-3 py-2 text-[12px] rounded-[5px] bg-[var(--ab-surface)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                  <button
                    type="submit"
                    disabled={generatingPitch}
                    className="px-4 py-1.5 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[12px] font-semibold cursor-pointer"
                  >
                    {generatingPitch ? 'Drafting…' : 'Generate deterministic pitch draft'}
                  </button>
                </form>
              )}

              {pitches.length === 0 ? (
                <p className="text-[12px] text-[var(--ab-ink-muted)]">No pitch drafts generated for this event yet.</p>
              ) : (
                <div className="space-y-3">
                  {pitches.map((draft) => (
                    <div
                      key={draft.id}
                      className="p-4 rounded-[5px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[11px]">
                          <span className="font-semibold text-[var(--ab-ink)]">{formatLabel(draft.template_key)}</span>
                          <span className="px-2 py-0.5 rounded bg-[var(--ab-surface)] border border-[var(--ab-border)] text-[var(--ab-ink-secondary)] uppercase font-semibold">
                            {draft.review_status}
                          </span>
                          <span className="text-[var(--ab-ink-muted)]">
                            {draft.is_ai_polished ? 'AI polished' : 'Deterministic template'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(draft.generated_body);
                              setCopiedId(draft.id);
                              setTimeout(() => setCopiedId(null), 1800);
                            }}
                            className="px-2.5 py-1 rounded text-[11px] font-semibold border border-[var(--ab-border-control)] bg-[var(--ab-surface)] text-[var(--ab-ink)] cursor-pointer"
                          >
                            {copiedId === draft.id ? 'Copied ✓' : 'Copy text'}
                          </button>
                          {canEdit && draft.review_status === 'draft' && (
                            <button
                              type="button"
                              onClick={() => handleUpdatePitchStatus(draft.id, 'reviewed')}
                              className="px-2.5 py-1 rounded text-[11px] font-semibold bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] cursor-pointer"
                            >
                              Mark reviewed
                            </button>
                          )}
                          {canEdit && draft.review_status === 'reviewed' && (
                            <button
                              type="button"
                              onClick={() => handleUpdatePitchStatus(draft.id, 'used')}
                              className="px-2.5 py-1 rounded text-[11px] font-semibold bg-emerald-700 text-white cursor-pointer"
                            >
                              Mark sent manually
                            </button>
                          )}
                        </div>
                      </div>

                      <pre className="whitespace-pre-wrap font-sans text-[12px] leading-relaxed bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-3 text-[var(--ab-ink)]">
                        {draft.generated_body}
                      </pre>

                      {draft.sourced_stats.length > 0 && (
                        <div className="text-[11px] text-[var(--ab-ink-muted)] space-y-1">
                          <p className="font-semibold text-[var(--ab-ink-secondary)]">Verified source citations used:</p>
                          {draft.sourced_stats.map((st, idx) => (
                            <p key={idx}>
                              • {st.fact} (
                              <a href={st.source_url} target="_blank" rel="noreferrer" className="text-[var(--ab-accent-text)] hover:underline">
                                source ↗
                              </a>
                              )
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
