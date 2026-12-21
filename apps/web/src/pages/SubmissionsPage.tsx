import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, formatIstDateTime, type ApiUser } from '../lib/api';

interface SubmissionRow {
  id: string;
  event_title: string;
  city: string;
  venue_name: string | null;
  start_date: string | null;
  category: string;
  organizer_name: string;
  business_email: string;
  business_phone: string | null;
  website_url: string | null;
  sponsorship_package_details: string | null;
  moderation_status: 'pending' | 'approved' | 'rejected' | 'spam';
  review_notes: string | null;
  reviewer_name: string | null;
  published_event_id: string | null;
  created_at: string;
}

export function SubmissionsPage({ user }: { user: ApiUser }) {
  const canModerate = user.role === 'admin' || user.role === 'planner';
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected' | 'spam'>('pending');
  const [rows, setRows] = useState<SubmissionRow[]>([]);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  async function loadQueue() {
    setLoading(true);
    setError(null);
    try {
      const q = filter === 'all' ? '' : `?status=${filter}`;
      const res = await apiFetch<{ submissions: SubmissionRow[] }>(`/api/v1/submissions${q}`);
      setRows(res.submissions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load moderation queue');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadQueue();
  }, [filter]);

  async function handleModerate(id: string, action: 'approve' | 'reject' | 'spam') {
    setError(null);
    setBanner(null);
    try {
      const res = await apiFetch<{ moderation_status: string; published_event_id?: string }>(
        `/api/v1/submissions/${id}/moderate`,
        {
          method: 'POST',
          body: JSON.stringify({ action, review_notes: notesById[id]?.trim() || undefined }),
        },
      );
      setBanner(
        action === 'approve'
          ? `Approved & published event (${res.published_event_id}).`
          : `Marked submission as ${res.moderation_status}.`,
      );
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Moderation failed');
    }
  }

  if (!canModerate) {
    return (
      <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-6 text-[13px] text-[var(--ab-ink-secondary)]">
        Organizer submission moderation requires the <strong>planner</strong> or <strong>admin</strong> role.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-[11px] font-semibold tracking-[1.76px] text-[var(--ab-accent-text)]">
            INBOUND &nbsp;/&nbsp; MODERATION
          </p>
          <h1 className="font-['Manrope',sans-serif] text-[30px] leading-[36px] font-semibold tracking-[-0.6px] text-[var(--ab-ink)]">
            Organizer submissions
          </h1>
          <p className="text-[13px] text-[var(--ab-ink-secondary)]">
            Review inbound race submissions before publishing to the active slate. Nothing is ever auto-published.
          </p>
        </div>
        <Link
          to="/submit"
          target="_blank"
          className="px-3.5 py-2 rounded-[5px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] text-[12px] font-semibold text-[var(--ab-ink)] hover:border-[var(--ab-accent)]"
        >
          Open public /submit form ↗
        </Link>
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

      <div className="flex flex-wrap gap-2">
        {(['pending', 'approved', 'rejected', 'spam', 'all'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setFilter(tab)}
            className={`px-3 py-1.5 rounded-[5px] text-[12px] font-semibold capitalize cursor-pointer ${
              filter === tab
                ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)]'
                : 'bg-[var(--ab-surface)] border border-[var(--ab-border-control)] text-[var(--ab-ink-secondary)]'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="text-[13px] text-[var(--ab-ink-muted)]">Loading moderation queue…</p>
      ) : rows.length === 0 ? (
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-8 text-center text-[13px] text-[var(--ab-ink-muted)]">
          No {filter === 'all' ? '' : filter} submissions right now.
        </div>
      ) : (
        <div className="space-y-3.5">
          {rows.map((sub) => (
            <article
              key={sub.id}
              className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[5px] p-5 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-[16px] font-semibold text-[var(--ab-ink)]">{sub.event_title}</h2>
                  <p className="text-[12px] text-[var(--ab-ink-muted)]">
                    {sub.city} · {sub.category} · {sub.start_date || 'Date TBC'} · Submitted {formatIstDateTime(sub.created_at)}
                  </p>
                </div>
                <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[var(--ab-ink-secondary)]">
                  {sub.moderation_status}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[12px] text-[var(--ab-ink-secondary)] bg-[var(--ab-surface-subtle)] p-3 rounded-[5px] border border-[var(--ab-border)]">
                <div>
                  <span className="text-[var(--ab-ink-muted)]">Organizer:</span> {sub.organizer_name}
                </div>
                <div>
                  <span className="text-[var(--ab-ink-muted)]">Business email:</span> {sub.business_email}
                </div>
                <div>
                  <span className="text-[var(--ab-ink-muted)]">Website:</span>{' '}
                  {sub.website_url ? (
                    <a href={sub.website_url} target="_blank" rel="noreferrer" className="text-[var(--ab-accent-text)] underline">
                      {sub.website_url}
                    </a>
                  ) : (
                    '—'
                  )}
                </div>
              </div>

              {sub.sponsorship_package_details && (
                <p className="text-[12px] text-[var(--ab-ink)]">
                  <strong>Sponsorship package:</strong> {sub.sponsorship_package_details}
                </p>
              )}

              {sub.moderation_status === 'pending' ? (
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <input
                    type="text"
                    value={notesById[sub.id] ?? ''}
                    onChange={(e) => setNotesById((prev) => ({ ...prev, [sub.id]: e.target.value }))}
                    placeholder="Optional moderation notes…"
                    className="flex-1 min-w-[200px] px-3 py-1.5 text-[12px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                  <button
                    type="button"
                    onClick={() => handleModerate(sub.id, 'approve')}
                    className="px-3.5 py-1.5 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[12px] font-semibold cursor-pointer"
                  >
                    Approve & publish
                  </button>
                  <button
                    type="button"
                    onClick={() => handleModerate(sub.id, 'reject')}
                    className="px-3 py-1.5 rounded-[5px] border border-[var(--ab-border-control)] text-[12px] font-semibold text-[var(--ab-ink-secondary)] cursor-pointer"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => handleModerate(sub.id, 'spam')}
                    className="px-3 py-1.5 rounded-[5px] text-[12px] font-semibold text-red-700 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                  >
                    Spam
                  </button>
                </div>
              ) : (
                <div className="text-[11px] text-[var(--ab-ink-muted)] flex flex-wrap gap-3">
                  <span>Reviewed by {sub.reviewer_name ?? 'staff'}</span>
                  {sub.published_event_id && (
                    <Link to={`/events/${sub.published_event_id}`} className="text-[var(--ab-accent-text)] underline">
                      View published event ↗
                    </Link>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
