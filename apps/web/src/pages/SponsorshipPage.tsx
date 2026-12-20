import { EVIDENCE_CLASSES, OPPORTUNITY_TYPES } from '@airborn/shared';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { EvidenceClassBadge, ScorePill, StatusPill, type FigmaStatusTone } from '../components/Badges';
import {
  apiFetch,
  formatIstDate,
  formatLabel,
  type ApiUser,
  type OrganizerDirectoryRow,
  type SponsorshipOpportunityRow,
  type SponsorshipSummary,
} from '../lib/api';

type IntelTab = 'opportunities' | 'organizers';

interface SponsorshipResponse {
  opportunities: SponsorshipOpportunityRow[];
  summary: SponsorshipSummary;
  featured: SponsorshipOpportunityRow | null;
  configured_cities: string[];
}

interface OrganizersResponse {
  organizers: OrganizerDirectoryRow[];
  total: number;
  configured_cities: string[];
}

function verificationTone(status: string): FigmaStatusTone {
  if (status === 'verified') return 'positive';
  if (status === 'rejected') return 'critical';
  return 'review';
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  if (str.includes('"') || str.includes(',') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function SponsorshipPage({ user }: { user: ApiUser }) {
  const [tab, setTab] = useState<IntelTab>('opportunities');
  const [city, setCity] = useState('');
  const [oppType, setOppType] = useState('');
  const [evidenceClass, setEvidenceClass] = useState('');
  const [verificationStatus, setVerificationStatus] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [sponsorData, setSponsorData] = useState<SponsorshipResponse | null>(null);
  const [orgData, setOrgData] = useState<OrganizersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const canVerify = user.role === 'planner' || user.role === 'admin';
  const canRedact = user.role === 'admin';

  async function loadOpportunities() {
    const params = new URLSearchParams();
    if (city) params.set('city', city);
    if (oppType) params.set('opportunity_type', oppType);
    if (evidenceClass) params.set('evidence_class', evidenceClass);
    if (verificationStatus) params.set('verification_status', verificationStatus);
    if (searchQuery.trim()) params.set('q', searchQuery.trim());
    const qs = params.toString();
    const res = await apiFetch<SponsorshipResponse>(`/api/v1/sponsorship${qs ? `?${qs}` : ''}`);
    setSponsorData(res);
  }

  async function loadOrganizers() {
    const params = new URLSearchParams();
    if (city) params.set('city', city);
    if (searchQuery.trim()) params.set('q', searchQuery.trim());
    const qs = params.toString();
    const res = await apiFetch<OrganizersResponse>(`/api/v1/organizers${qs ? `?${qs}` : ''}`);
    setOrgData(res);
  }

  useEffect(() => {
    setError(null);
    if (tab === 'opportunities') {
      loadOpportunities().catch((e: Error) => setError(e.message));
    } else {
      loadOrganizers().catch((e: Error) => setError(e.message));
    }
  }, [tab, city, oppType, evidenceClass, verificationStatus, searchQuery]);

  async function handleVerifyOpportunity(id: string, nextStatus: 'verified' | 'rejected' | 'unverified') {
    setBusyId(id);
    setStatusMsg(null);
    setError(null);
    try {
      await apiFetch(`/api/v1/sponsorship/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ verification_status: nextStatus }),
      });
      setStatusMsg(`Opportunity marked as ${nextStatus} and logged in the audit ledger.`);
      await loadOpportunities();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update verification status');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRedactOrganizer(org: OrganizerDirectoryRow) {
    const confirmed = window.confirm(
      `Redact all stored business contact data (email, phone, source URL, WhatsApp permission) for "${org.name}" under DPDP Act 2023?`,
    );
    if (!confirmed) return;

    setBusyId(org.id);
    setStatusMsg(null);
    setError(null);
    try {
      await apiFetch(`/api/v1/organizers/${org.id}/personal-data`, {
        method: 'DELETE',
        body: JSON.stringify({ reason: 'Admin DPDP Act 2023 redaction via Sponsorship Intelligence directory' }),
      });
      setStatusMsg(`Contact fields redacted for ${org.name}. Audit log recorded without retaining personal data.`);
      await loadOrganizers();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to redact organizer contact data');
    } finally {
      setBusyId(null);
    }
  }

  function handleExportCsv() {
    if (!sponsorData || sponsorData.opportunities.length === 0) return;
    const headers = [
      'Event',
      'City',
      'Date (IST)',
      'Fit Score',
      'Band',
      'Opportunity Type',
      'Evidence Class',
      'Verification',
      'Confidence',
      'Historical Sponsors',
      'Evidence Excerpt',
      'Source URL',
    ];
    const rows = sponsorData.opportunities.map((o) => [
      o.event_title,
      o.city,
      formatIstDate(o.start_at_utc),
      Math.round(o.overall_score),
      o.priority_band,
      formatLabel(o.opportunity_type),
      formatLabel(o.evidence_class),
      o.verification_status,
      `${Math.round(o.confidence)}%`,
      o.historical_sponsors.join('; '),
      o.evidence_text,
      o.source_url,
    ]);
    const csv = [headers.map(escapeCsvCell).join(','), ...rows.map((r) => r.map(escapeCsvCell).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `airborn-sponsorship-shortlist-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const cities = sponsorData?.configured_cities ?? orgData?.configured_cities ?? ['Nashik', 'Mumbai', 'Pune'];
  const summary = sponsorData?.summary;
  const featured = sponsorData?.featured;
  const verifiedShare =
    summary && summary.total > 0 ? Math.round((summary.verified_count / summary.total) * 100) : 0;

  return (
    <div className="space-y-[20px]">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-[4px]">
          <p className="text-[10px] font-semibold leading-[14px] tracking-[1.8px] text-[var(--ab-ink-muted)] uppercase">
            PARTNERSHIPS &nbsp;/&nbsp; INTELLIGENCE
          </p>
          <h1 className="font-display text-[36px] sm:text-[42px] font-bold leading-[1.2] tracking-[-0.84px] text-[var(--ab-ink)]">
            Sponsorship intelligence
          </h1>
          <p className="text-[14px] leading-[20px] text-[var(--ab-ink-muted)]">
            Compare verified partnership evidence, opportunity types and organizer contacts without fabricated budgets.
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          disabled={!sponsorData || sponsorData.opportunities.length === 0 || tab !== 'opportunities'}
          className="inline-flex items-center self-start sm:self-center bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[6px] px-[14px] py-[10px] text-[12px] font-semibold text-[var(--ab-ink)] hover:bg-[var(--ab-surface-subtle)] disabled:opacity-50 transition cursor-pointer"
        >
          Export shortlist &nbsp;↓
        </button>
      </div>

      {/* View Switcher Tabs */}
      <div className="flex flex-wrap items-center gap-[8px]">
        <button
          type="button"
          onClick={() => setTab('opportunities')}
          className={`px-[13px] py-[8px] rounded-[5px] text-[12px] font-semibold border transition cursor-pointer ${
            tab === 'opportunities'
              ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] border-[var(--ab-btn-primary-bg)]'
              : 'bg-[var(--ab-surface)] text-[var(--ab-ink-muted)] border-[var(--ab-border-control)] hover:border-[var(--ab-accent)] hover:text-[var(--ab-ink)]'
          }`}
        >
          Opportunities
        </button>
        <button
          type="button"
          onClick={() => setTab('organizers')}
          className={`px-[13px] py-[8px] rounded-[5px] text-[12px] font-semibold border transition cursor-pointer ${
            tab === 'organizers'
              ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] border-[var(--ab-btn-primary-bg)]'
              : 'bg-[var(--ab-surface)] text-[var(--ab-ink-muted)] border-[var(--ab-border-control)] hover:border-[var(--ab-accent)] hover:text-[var(--ab-ink)]'
          }`}
        >
          Organizers &amp; DPDP
        </button>
      </div>

      {statusMsg && (
        <div className="rounded-[8px] border border-[var(--ab-alert-ok-border)] bg-[var(--ab-badge-pos-bg)] px-4 py-2.5 text-[12px] font-medium text-[var(--ab-badge-pos-text)]">
          {statusMsg}
        </div>
      )}

      {error && (
        <div className="rounded-[8px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] px-4 py-2.5 text-[12px] text-[var(--ab-badge-crit-text)]">
          {error}
        </div>
      )}

      {tab === 'opportunities' && (
        <>
          {/* Figma 3:17 Summary Split: Dark Feature + Evidence Coverage */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-[12px] items-stretch">
            <div className="lg:col-span-8 bg-[#252923] dark:bg-[#1e231c] border border-transparent dark:border-[var(--ab-border)] rounded-[8px] p-[20px] flex flex-col justify-between gap-[12px]">
              <div className="space-y-[8px]">
                <p className="text-[10px] font-semibold leading-[14px] tracking-[1.8px] text-[#d5ddc6] uppercase">
                  TOP VERIFIED OPPORTUNITY
                </p>
                {featured ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="font-display text-[26px] sm:text-[28px] font-bold leading-[1.25] tracking-[-0.56px] text-[#f3f1ea]">
                        {featured.event_title}
                      </h2>
                    </div>
                    <p className="text-[12px] font-semibold text-[#d5ddc6]">
                      {featured.city} &nbsp;·&nbsp; {formatLabel(featured.opportunity_type)} &nbsp;·&nbsp; Fit score{' '}
                      {Math.round(featured.overall_score)} / 100 ({featured.priority_band})
                    </p>
                    <p className="text-[13px] leading-[18px] text-[#e1e3da]">“{featured.evidence_text}”</p>
                  </>
                ) : (
                  <>
                    <h2 className="font-display text-[24px] font-bold text-[#f3f1ea]">
                      No active verified opportunities in this filter.
                    </h2>
                    <p className="text-[13px] leading-[18px] text-[#d8dcd2]">
                      Broaden the city filter or verify pending records in the comparison table below.
                    </p>
                  </>
                )}
              </div>

              {featured && (
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <Link
                    to={`/events/${featured.event_id}`}
                    className="inline-flex items-center bg-white border border-[#dddcd2] rounded-[6px] px-[14px] py-[10px] text-[12px] font-semibold text-[#252923] hover:bg-[#faf9f5] transition"
                  >
                    View event profile &nbsp;↗
                  </Link>
                  <a
                    href={featured.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center rounded-[6px] border border-[#525a4b] px-[14px] py-[10px] text-[12px] font-semibold text-[#e1e3da] hover:bg-[#30352f] transition"
                  >
                    Source evidence &nbsp;↗
                  </a>
                </div>
              )}
            </div>

            <div className="lg:col-span-4 bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[18px] flex flex-col justify-between gap-[10px]">
              <div className="space-y-[8px]">
                <p className="text-[10px] font-semibold leading-[14px] tracking-[1.8px] text-[var(--ab-ink-muted)] uppercase">
                  EVIDENCE COVERAGE
                </p>
                <p className="font-display text-[31px] font-bold leading-[40px] tracking-[-0.62px] text-[var(--ab-ink)]">
                  {summary?.confirmed_availability ?? 0} confirmed
                </p>
                <p className="text-[12px] text-[var(--ab-ink-muted)]">
                  {verifiedShare}% verified &nbsp;·&nbsp; {summary?.historical_sponsorship_evidence ?? 0} historical
                  &nbsp;·&nbsp; {summary?.potential_opportunity ?? 0} potential
                </p>
                <div className="h-px bg-[var(--ab-border)] w-full my-1" />
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  <div className="rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] p-2">
                    <div className="font-semibold text-[var(--ab-ink)]">{summary?.verified_count ?? 0}</div>
                    <div className="text-[var(--ab-ink-muted)]">Verified</div>
                  </div>
                  <div className="rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] p-2">
                    <div className="font-semibold text-[var(--ab-ink)]">{summary?.unverified_count ?? 0}</div>
                    <div className="text-[var(--ab-ink-muted)]">Pending</div>
                  </div>
                  <div className="rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] p-2">
                    <div className="font-semibold text-[var(--ab-ink)]">{summary?.rejected_count ?? 0}</div>
                    <div className="text-[var(--ab-ink-muted)]">Rejected</div>
                  </div>
                </div>
              </div>
              <p className="text-[11px] font-medium text-[var(--ab-ink-muted)] leading-[16px]">
                Every claim cites a source URL — no budgets or audience figures invented.
              </p>
            </div>
          </div>

          {/* Opportunity Comparison Card */}
          <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[14px]">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-[20px] font-bold leading-[28px] tracking-[-0.4px] text-[var(--ab-ink)]">
                  Opportunity comparison
                </h2>
                <p className="text-[12px] text-[var(--ab-ink-muted)]">
                  Ranked by live AIRBORN fit score · {sponsorData?.opportunities.length ?? 0} matching records
                </p>
              </div>
            </div>

            {/* Filter Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search event, sponsor, excerpt…"
                className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
              />
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                aria-label="Filter by city"
                className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] px-2.5 py-2 text-[12px] text-[var(--ab-ink)]"
              >
                <option value="">All cities</option>
                {cities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={oppType}
                onChange={(e) => setOppType(e.target.value)}
                aria-label="Filter by opportunity type"
                className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] px-2.5 py-2 text-[12px] text-[var(--ab-ink)]"
              >
                <option value="">All 12 opportunity types</option>
                {OPPORTUNITY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {formatLabel(t)}
                  </option>
                ))}
              </select>
              <select
                value={evidenceClass}
                onChange={(e) => setEvidenceClass(e.target.value)}
                aria-label="Filter by evidence class"
                className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] px-2.5 py-2 text-[12px] text-[var(--ab-ink)]"
              >
                <option value="">All 4 evidence classes</option>
                {EVIDENCE_CLASSES.map((ec) => (
                  <option key={ec} value={ec}>
                    {formatLabel(ec)}
                  </option>
                ))}
              </select>
              <select
                value={verificationStatus}
                onChange={(e) => setVerificationStatus(e.target.value)}
                aria-label="Filter by verification status"
                className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] px-2.5 py-2 text-[12px] text-[var(--ab-ink)]"
              >
                <option value="">All verification states</option>
                <option value="verified">Verified</option>
                <option value="unverified">Unverified</option>
                <option value="rejected">Rejected</option>
              </select>
            </div>

            {!sponsorData ? (
              <div className="text-[13px] text-[var(--ab-ink-muted)] py-6">Loading sponsorship evidence…</div>
            ) : sponsorData.opportunities.length === 0 ? (
              <div className="rounded-[6px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] p-6 text-center text-[13px] text-[var(--ab-ink-muted)]">
                No sponsorship evidence records match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[820px]">
                  <thead>
                    <tr className="border-b border-[var(--ab-border)] text-[10px] font-semibold uppercase tracking-[1.2px] text-[var(--ab-ink-muted)]">
                      <th className="py-2.5 pr-4">Event &amp; City</th>
                      <th className="py-2.5 pr-4">Fit</th>
                      <th className="py-2.5 pr-4">Opportunity &amp; Class</th>
                      <th className="py-2.5 pr-4">Evidence &amp; Historical Sponsors</th>
                      <th className="py-2.5 pr-4">Status</th>
                      {canVerify && <th className="py-2.5 text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ab-border)] text-[12px]">
                    {sponsorData.opportunities.map((opp) => (
                      <tr key={opp.id} className="align-top">
                        <td className="py-3.5 pr-4 max-w-[230px]">
                          <Link
                            to={`/events/${opp.event_id}`}
                            className="font-semibold text-[var(--ab-ink)] hover:text-[var(--ab-accent-strong)] hover:underline block"
                          >
                            {opp.event_title}
                          </Link>
                          <div className="text-[11px] text-[var(--ab-ink-muted)] mt-0.5">
                            {opp.city} · {formatIstDate(opp.start_at_utc)}
                          </div>
                          {opp.organizer_name && (
                            <div className="text-[11px] text-[var(--ab-ink-faint)] mt-0.5">{opp.organizer_name}</div>
                          )}
                        </td>
                        <td className="py-3.5 pr-4 whitespace-nowrap">
                          <ScorePill score={opp.overall_score} band={opp.priority_band} />
                          <div className="text-[10px] text-[var(--ab-ink-muted)] mt-1">
                            Ev conf {Math.round(opp.confidence)}%
                          </div>
                        </td>
                        <td className="py-3.5 pr-4 space-y-1.5 whitespace-nowrap">
                          <div className="font-semibold text-[var(--ab-ink)]">{formatLabel(opp.opportunity_type)}</div>
                          <EvidenceClassBadge evidenceClass={opp.evidence_class} />
                        </td>
                        <td className="py-3.5 pr-4 max-w-[340px] space-y-1.5">
                          <p className="text-[var(--ab-ink)] leading-[17px]">“{opp.evidence_text}”</p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <a
                              href={opp.source_url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[11px] font-semibold text-[var(--ab-accent-strong)] hover:underline"
                            >
                              Source ↗
                            </a>
                            {opp.historical_sponsors.map((sp) => (
                              <span
                                key={sp}
                                className="inline-flex items-center px-1.5 py-0.5 rounded-[4px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[10px] text-[var(--ab-ink-muted)]"
                              >
                                {sp}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="py-3.5 pr-4 whitespace-nowrap">
                          <StatusPill label={formatLabel(opp.verification_status)} tone={verificationTone(opp.verification_status)} />
                        </td>
                        {canVerify && (
                          <td className="py-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {opp.verification_status !== 'verified' && (
                                <button
                                  type="button"
                                  disabled={busyId === opp.id}
                                  onClick={() => handleVerifyOpportunity(opp.id, 'verified')}
                                  className="rounded-[5px] border border-[var(--ab-alert-ok-border)] bg-[var(--ab-badge-pos-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ab-badge-pos-text)] hover:opacity-85 disabled:opacity-50 cursor-pointer"
                                >
                                  Verify
                                </button>
                              )}
                              {opp.verification_status !== 'rejected' && (
                                <button
                                  type="button"
                                  disabled={busyId === opp.id}
                                  onClick={() => handleVerifyOpportunity(opp.id, 'rejected')}
                                  className="rounded-[5px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ab-badge-crit-text)] hover:opacity-85 disabled:opacity-50 cursor-pointer"
                                >
                                  Reject
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'organizers' && (
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[14px]">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[20px] font-bold leading-[28px] tracking-[-0.4px] text-[var(--ab-ink)]">
                Organizers &amp; DPDP directory
              </h2>
              <p className="text-[12px] text-[var(--ab-ink-muted)]">
                Public business contacts only, with source provenance and retention expiry dates under DPDP Act 2023.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search organizer or sponsor…"
                className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
              />
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                aria-label="Filter organizers by city"
                className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface-subtle)] px-2.5 py-2 text-[12px] text-[var(--ab-ink)]"
              >
                <option value="">All cities</option>
                {cities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!orgData ? (
            <div className="text-[13px] text-[var(--ab-ink-muted)] py-6">Loading organizers directory…</div>
          ) : orgData.organizers.length === 0 ? (
            <div className="rounded-[6px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] p-6 text-center text-[13px] text-[var(--ab-ink-muted)]">
              No organizers match the current filters.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {orgData.organizers.map((org) => {
                const hasContact = Boolean(org.public_business_email || org.public_business_phone);
                return (
                  <div
                    key={org.id}
                    className="rounded-[8px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="font-display text-[17px] font-bold text-[var(--ab-ink)]">{org.name}</h3>
                          <p className="text-[11px] text-[var(--ab-ink-muted)]">
                            {org.city ?? 'Multi-city'} · {org.event_count} linked event{org.event_count === 1 ? '' : 's'}
                            {org.credibility_score !== null ? ` · Credibility ${Math.round(org.credibility_score)}/100` : ''}
                          </p>
                        </div>
                        {org.website_url && (
                          <a
                            href={org.website_url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[11px] font-semibold text-[var(--ab-accent-strong)] hover:underline shrink-0"
                          >
                            Site ↗
                          </a>
                        )}
                      </div>

                      {/* Contact & DPDP Provenance */}
                      <div className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface)] p-3 space-y-1.5 text-[12px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--ab-ink-muted)]">Business email</span>
                          <span className="font-medium text-[var(--ab-ink)]">
                            {org.public_business_email ?? 'Redacted / none stored'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--ab-ink-muted)]">Business phone</span>
                          <span className="font-medium text-[var(--ab-ink)]">
                            {org.public_business_phone ?? 'Redacted / none stored'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--ab-ink-muted)]">WhatsApp click-to-chat</span>
                          <StatusPill
                            label={org.phone_permitted_whatsapp ? 'Permitted' : 'Disabled'}
                            tone={org.phone_permitted_whatsapp ? 'positive' : 'neutral'}
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--ab-ink-muted)]">DPDP retention expiry</span>
                          <span className="text-[11px] font-medium text-[var(--ab-ink)]">
                            {formatIstDate(org.retention_expires_at)}
                          </span>
                        </div>
                        {org.phone_source_url && (
                          <div className="pt-1 border-t border-[var(--ab-border)] text-[11px]">
                            <a
                              href={org.phone_source_url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[var(--ab-accent-strong)] hover:underline break-all"
                            >
                              Contact provenance ↗
                            </a>
                          </div>
                        )}
                      </div>

                      {/* Linked Events */}
                      {org.linked_events.length > 0 && (
                        <div className="space-y-1">
                          <p className="text-[10px] font-semibold uppercase tracking-[1.2px] text-[var(--ab-ink-muted)]">
                            Linked events
                          </p>
                          <div className="space-y-1">
                            {org.linked_events.map((le) => (
                              <div key={le.event_id} className="flex items-center justify-between gap-2 text-[12px]">
                                <Link
                                  to={`/events/${le.event_id}`}
                                  className="text-[var(--ab-ink)] hover:text-[var(--ab-accent-strong)] hover:underline truncate"
                                >
                                  {le.title}
                                </Link>
                                <span className="text-[11px] text-[var(--ab-ink-muted)] shrink-0">
                                  {formatIstDate(le.start_at_utc)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {org.historical_sponsors.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {org.historical_sponsors.map((sp) => (
                            <span
                              key={sp}
                              className="inline-flex items-center px-2 py-0.5 rounded-[4px] bg-[var(--ab-surface)] border border-[var(--ab-border)] text-[11px] text-[var(--ab-ink-muted)]"
                            >
                              Past sponsor: {sp}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {canRedact && (
                      <div className="pt-2 border-t border-[var(--ab-border)] flex items-center justify-between gap-2">
                        <span className="text-[11px] text-[var(--ab-ink-muted)]">
                          {hasContact ? 'One-click DPDP contact erasure' : 'No personal contact data stored'}
                        </span>
                        <button
                          type="button"
                          disabled={!hasContact || busyId === org.id}
                          onClick={() => handleRedactOrganizer(org)}
                          className="rounded-[5px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ab-badge-crit-text)] hover:opacity-85 disabled:opacity-45 cursor-pointer"
                        >
                          DPDP Redact Contact
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
