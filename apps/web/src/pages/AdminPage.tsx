import {
  DEFAULT_CATEGORIES,
  DEFAULT_CITIES,
  DEFAULT_SCORING_WEIGHTS,
  OPPORTUNITY_TYPES,
  type OpportunityType,
  type ScoringWeightsConfig,
  type UserRole,
} from '@airborn/shared';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { QuotaPill, RoleBadge, StatusPill, getInitials } from '../components/Badges';
import { DistributionsPanel } from '../components/DistributionsPanel';
import {
  apiFetch,
  formatIstDateTime,
  formatLabel,
  type ApiUser,
  type QuotaSnapshot,
} from '../lib/api';

interface AllowlistUserRow {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  is_allowlisted: number;
  last_login_at: string | null;
}

interface AuditLogRow {
  id: string;
  actor_email: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  metadata_json: string;
  created_at: string;
}

type SettingsTab = 'workspace' | 'distributions' | 'team' | 'quota' | 'audit';

export function AdminPage({ user }: { user: ApiUser }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get('tab') as SettingsTab | null) ?? 'workspace';
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    ['workspace', 'distributions', 'team', 'quota', 'audit'].includes(initialTab) ? initialTab : 'workspace',
  );

  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);
  const [users, setUsers] = useState<AllowlistUserRow[]>([]);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);

  const [citiesInput, setCitiesInput] = useState('Nashik, Mumbai, Pune');
  const [categoriesInput, setCategoriesInput] = useState('');
  const [keywordsInput, setKeywordsInput] = useState('');
  const [weights, setWeights] = useState<ScoringWeightsConfig>(() => structuredClone(DEFAULT_SCORING_WEIGHTS));
  const [seedCities, setSeedCities] = useState<string[]>([...DEFAULT_CITIES]);
  const [seedCategories, setSeedCategories] = useState<string[]>(['Running', 'Trail running', 'Functional fitness', 'Cycling', 'Endurance']);
  const [seedOppTypes, setSeedOppTypes] = useState<OpportunityType[]>([
    'apparel_partner',
    'merchandise_partner',
    'fitness_partner',
    'volunteer_apparel',
    'title_sponsor',
    'community_partner',
  ]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('planner');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  async function loadAll() {
    const [qRes, prefRes] = await Promise.all([
      apiFetch<{ quota: QuotaSnapshot }>('/api/v1/admin/quota'),
      apiFetch<{
        preferences: {
          cities?: string[];
          categories?: string[];
          brand_focus?: { keywords?: string[]; priority_opportunity_types?: OpportunityType[] };
          scoring_weights?: ScoringWeightsConfig;
          onboarding?: { seeded_cities?: string[]; seeded_categories?: string[] };
        };
      }>('/api/v1/preferences'),
    ]);
    setQuota(qRes.quota);
    if (prefRes.preferences.cities) {
      setCitiesInput(prefRes.preferences.cities.join(', '));
      setSeedCities(prefRes.preferences.cities);
    }
    if (prefRes.preferences.categories) setCategoriesInput(prefRes.preferences.categories.join(', '));
    if (prefRes.preferences.brand_focus?.keywords) {
      setKeywordsInput(prefRes.preferences.brand_focus.keywords.join(', '));
    }
    if (prefRes.preferences.brand_focus?.priority_opportunity_types) {
      setSeedOppTypes(prefRes.preferences.brand_focus.priority_opportunity_types);
    }
    if (prefRes.preferences.onboarding?.seeded_categories) {
      setSeedCategories(prefRes.preferences.onboarding.seeded_categories);
    }
    if (prefRes.preferences.scoring_weights) {
      setWeights(prefRes.preferences.scoring_weights);
    }

    if (user.role === 'admin') {
      const [uRes, lRes] = await Promise.all([
        apiFetch<{ users: AllowlistUserRow[] }>('/api/v1/admin/users'),
        apiFetch<{ logs: AuditLogRow[] }>('/api/v1/admin/audit-logs'),
      ]);
      setUsers(uRes.users);
      setLogs(lRes.logs);
    }
  }

  useEffect(() => {
    loadAll();
  }, [user.role]);

  function selectTab(tab: SettingsTab) {
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  }

  async function handleSavePreferences(e: React.FormEvent) {
    e.preventDefault();
    setStatusMsg(null);
    const cities = citiesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const categories = categoriesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const keywords = keywordsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    await apiFetch('/api/v1/preferences', {
      method: 'PATCH',
      body: JSON.stringify({
        cities,
        categories,
        brand_focus: {
          priority_categories: categories.slice(0, 5),
          priority_opportunity_types: [
            'apparel_partner',
            'merchandise_partner',
            'fitness_partner',
            'volunteer_apparel',
            'title_sponsor',
          ],
          keywords,
        },
      }),
    });
    setStatusMsg('Workspace preferences saved to D1.');
  }

  const relevanceSum =
    weights.relevance.plannerInterest +
    weights.relevance.brandFit +
    weights.relevance.audienceRelevance +
    weights.relevance.location +
    weights.relevance.organizerCredibility;
  const sponsorshipSum =
    weights.sponsorship.evidenceStrength +
    weights.sponsorship.opportunityTypeFit +
    weights.sponsorship.contactability +
    weights.sponsorship.timingLeadTime;
  const blendSum = weights.overallBlend.relevance + weights.overallBlend.sponsorship;
  const weightsValid =
    Math.abs(relevanceSum - 100) < 0.01 &&
    Math.abs(sponsorshipSum - 100) < 0.01 &&
    Math.abs(blendSum - 1) < 0.001;

  async function handleSaveWeights(e: React.FormEvent) {
    e.preventDefault();
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      await apiFetch('/api/v1/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ scoring_weights: weights }),
      });
      setStatusMsg('Scoring weights saved to D1. Cached event scores will refresh automatically on next read.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save scoring weights');
    }
  }

  async function handleApplyOnboardingSeed() {
    setStatusMsg(null);
    setErrorMsg(null);
    if (seedCities.length === 0 || seedCategories.length === 0 || seedOppTypes.length === 0) {
      setErrorMsg('Select at least one city, discipline, and opportunity type for onboarding seed.');
      return;
    }
    try {
      const keywords = keywordsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await apiFetch('/api/v1/preferences', {
        method: 'PATCH',
        body: JSON.stringify({
          cities: seedCities,
          brand_focus: {
            priority_categories: seedCategories,
            priority_opportunity_types: seedOppTypes,
            keywords,
          },
          onboarding: {
            completed: true,
            seeded_cities: seedCities,
            seeded_categories: seedCategories,
            priority_opportunity_types: seedOppTypes,
          },
        }),
      });
      setCitiesInput(seedCities.join(', '));
      setStatusMsg('Onboarding seed applied to D1 preferences.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply onboarding seed');
    }
  }

  function toggleString(list: string[], value: string, setter: (next: string[]) => void) {
    setter(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
  }

  function toggleOppType(value: OpportunityType) {
    setSeedOppTypes((prev) => (prev.includes(value) ? prev.filter((x) => x !== value) : [...prev, value]));
  }

  async function handleAddUser(e: React.FormEvent) {
    e.preventDefault();
    if (!newEmail.trim() || !newName.trim()) return;
    await apiFetch('/api/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify({ email: newEmail.trim(), name: newName.trim(), role: newRole }),
    });
    setNewEmail('');
    setNewName('');
    setStatusMsg('Staff member added to allowlist and recorded in D1 audit ledger.');
    await loadAll();
  }

  const scoringModelCard = (
    <form
      onSubmit={handleSaveWeights}
      className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[10px]"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-[19px] font-bold text-[var(--ab-ink)]">Scoring model</h2>
        <StatusPill
          label={`${weights.overallBlend.relevance.toFixed(1)} R + ${weights.overallBlend.sponsorship.toFixed(1)} S`}
          tone={weightsValid ? 'positive' : 'critical'}
        />
      </div>

      <div className="grid grid-cols-3 gap-2 text-[11px]">
        <label className="space-y-1">
          <span className="text-[var(--ab-ink-muted)] font-semibold">Relevance (R)</span>
          <input
            type="number"
            step="0.1"
            min="0.1"
            max="0.9"
            disabled={user.role !== 'admin'}
            value={weights.overallBlend.relevance}
            onChange={(e) => {
              const r = Number(e.target.value);
              setWeights({
                ...weights,
                overallBlend: { relevance: r, sponsorship: Number((1 - r).toFixed(2)) },
              });
            }}
            className="w-full rounded-[5px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-2 py-1.5 text-[12px] text-[var(--ab-ink)] disabled:opacity-60"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[var(--ab-ink-muted)] font-semibold">Shrinkage k</span>
          <input
            type="number"
            step="1"
            min="1"
            max="50"
            disabled={user.role !== 'admin'}
            value={weights.shrinkageK}
            onChange={(e) => setWeights({ ...weights, shrinkageK: Number(e.target.value) })}
            className="w-full rounded-[5px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-2 py-1.5 text-[12px] text-[var(--ab-ink)] disabled:opacity-60"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[var(--ab-ink-muted)] font-semibold">Low conf %</span>
          <input
            type="number"
            step="1"
            min="20"
            max="90"
            disabled={user.role !== 'admin'}
            value={weights.lowConfidenceThreshold}
            onChange={(e) => setWeights({ ...weights, lowConfidenceThreshold: Number(e.target.value) })}
            className="w-full rounded-[5px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-2 py-1.5 text-[12px] text-[var(--ab-ink)] disabled:opacity-60"
          />
        </label>
      </div>

      <div className="space-y-1.5 pt-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-semibold text-[var(--ab-ink)]">Relevance R components</span>
          <span className={Math.abs(relevanceSum - 100) < 0.01 ? 'text-[var(--ab-badge-pos-text)] font-semibold' : 'text-[var(--ab-badge-crit-text)] font-semibold'}>
            Sum: {relevanceSum} / 100
          </span>
        </div>
        {(
          [
            ['plannerInterest', 'Planner interest'],
            ['brandFit', 'Brand fit'],
            ['audienceRelevance', 'Audience relevance'],
            ['location', 'Location fit'],
            ['organizerCredibility', 'Organizer credibility'],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="flex items-center justify-between gap-2 text-[12px] text-[var(--ab-ink)]">
            <span>{label}</span>
            <input
              type="number"
              min="0"
              max="100"
              disabled={user.role !== 'admin'}
              value={weights.relevance[key]}
              onChange={(e) =>
                setWeights({
                  ...weights,
                  relevance: { ...weights.relevance, [key]: Number(e.target.value) },
                })
              }
              className="w-16 text-right rounded-[5px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-2 py-1 text-[12px] text-[var(--ab-ink)] disabled:opacity-60"
            />
          </label>
        ))}
      </div>

      <div className="space-y-1.5 pt-1 border-t border-[var(--ab-border)]">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-semibold text-[var(--ab-ink)]">Sponsorship S components</span>
          <span className={Math.abs(sponsorshipSum - 100) < 0.01 ? 'text-[var(--ab-badge-pos-text)] font-semibold' : 'text-[var(--ab-badge-crit-text)] font-semibold'}>
            Sum: {sponsorshipSum} / 100
          </span>
        </div>
        {(
          [
            ['evidenceStrength', 'Evidence strength'],
            ['opportunityTypeFit', 'Opportunity type fit'],
            ['contactability', 'Contactability'],
            ['timingLeadTime', 'Timing lead window'],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="flex items-center justify-between gap-2 text-[12px] text-[var(--ab-ink)]">
            <span>{label}</span>
            <input
              type="number"
              min="0"
              max="100"
              disabled={user.role !== 'admin'}
              value={weights.sponsorship[key]}
              onChange={(e) =>
                setWeights({
                  ...weights,
                  sponsorship: { ...weights.sponsorship, [key]: Number(e.target.value) },
                })
              }
              className="w-16 text-right rounded-[5px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-2 py-1 text-[12px] text-[var(--ab-ink)] disabled:opacity-60"
            />
          </label>
        ))}
      </div>

      {user.role === 'admin' && (
        <div className="flex items-center gap-2 pt-2">
          <button
            type="submit"
            disabled={!weightsValid}
            className="rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-[12px] py-[8px] text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] disabled:opacity-45 cursor-pointer"
          >
            Save scoring weights
          </button>
          <button
            type="button"
            onClick={() => setWeights(structuredClone(DEFAULT_SCORING_WEIGHTS))}
            className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-[12px] py-[8px] text-[12px] font-semibold text-[var(--ab-ink-muted)] hover:text-[var(--ab-ink)] cursor-pointer"
          >
            Reset defaults
          </button>
        </div>
      )}
    </form>
  );

  return (
    <div className="space-y-[20px]">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-[4px]">
          <p className="text-[10px] font-semibold leading-[14px] tracking-[1.7px] text-[var(--ab-ink-muted)] uppercase">
            ADMINISTRATION &nbsp;/&nbsp; WORKSPACE
          </p>
          <h1 className="font-display text-[36px] sm:text-[42px] font-bold leading-[1.2] tracking-[-0.84px] text-[var(--ab-ink)]">
            Settings & administration
          </h1>
          <p className="text-[14px] leading-[20px] text-[var(--ab-ink-muted)]">
            Manage workspace preferences, scoring weights, free-tier quota governor and team access.
          </p>
        </div>

        {quota && <QuotaPill state={quota.overall_state} ratio={quota.metrics.d1_writes.ratio} />}
      </div>

      {/* Settings Tabs */}
      <div className="flex flex-wrap items-center gap-[8px]">
        {(
          [
            ['workspace', 'Workspace'],
            ['distributions', 'Distributions & alerts'],
            ['team', 'Team access'],
            ['quota', 'Quota & scoring'],
            ['audit', 'Audit ledger'],
          ] as Array<[SettingsTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => selectTab(key)}
            className={`px-[13px] py-[8px] rounded-[5px] text-[12px] font-semibold border transition cursor-pointer ${
              activeTab === key
                ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] border-[var(--ab-btn-primary-bg)]'
                : 'bg-[var(--ab-surface)] text-[var(--ab-ink-muted)] border-[var(--ab-border-control)] hover:border-[var(--ab-accent)] hover:text-[var(--ab-ink)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {statusMsg && (
        <div className="rounded-[8px] border border-[var(--ab-alert-ok-border)] bg-[var(--ab-badge-pos-bg)] px-4 py-2.5 text-[12px] font-medium text-[var(--ab-badge-pos-text)]">
          {statusMsg}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-[8px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] px-4 py-2.5 text-[12px] font-medium text-[var(--ab-badge-crit-text)]">
          {errorMsg}
        </div>
      )}

      {/* Distributions & Alerts Tab (Phase 4: Telegram, .ics Feeds & Forecasts) */}
      {activeTab === 'distributions' && <DistributionsPanel user={user} />}

      {/* Workspace + Scoring Split */}
      {activeTab === 'workspace' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-[14px] items-start">
          <form
            onSubmit={handleSavePreferences}
            className="lg:col-span-7 bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[11px]"
          >
            <div>
              <h2 className="font-display text-[19px] font-bold leading-[27px] text-[var(--ab-ink)]">
                Workspace preferences
              </h2>
              <p className="text-[12px] text-[var(--ab-ink-muted)]">
                Cities and disciplines are stored as runtime D1 configuration, not hardcoded logic.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[12px] font-semibold text-[var(--ab-ink)]">Active markets (cities)</label>
              <input
                type="text"
                disabled={user.role !== 'admin'}
                value={citiesInput}
                onChange={(e) => setCitiesInput(e.target.value)}
                className="w-full rounded-[8px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-[11px] py-[9px] text-[13px] text-[var(--ab-ink)] disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[12px] font-semibold text-[var(--ab-ink)]">Configured disciplines</label>
              <input
                type="text"
                disabled={user.role !== 'admin'}
                value={categoriesInput}
                onChange={(e) => setCategoriesInput(e.target.value)}
                className="w-full rounded-[8px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-[11px] py-[9px] text-[13px] text-[var(--ab-ink)] disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[12px] font-semibold text-[var(--ab-ink)]">Brand fit keywords</label>
              <textarea
                rows={3}
                disabled={user.role !== 'admin'}
                value={keywordsInput}
                onChange={(e) => setKeywordsInput(e.target.value)}
                className="w-full rounded-[8px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-[11px] py-[9px] text-[13px] text-[var(--ab-ink)] disabled:opacity-60"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <span className="block text-[12px] font-semibold text-[var(--ab-ink)]">Time zone</span>
                <div className="rounded-[8px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-[11px] py-[9px] text-[13px] text-[var(--ab-ink)]">
                  Asia/Kolkata (IST) · UTC storage
                </div>
              </div>
              <div className="space-y-1.5">
                <span className="block text-[12px] font-semibold text-[var(--ab-ink)]">Infrastructure budget</span>
                <div className="rounded-[8px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-[11px] py-[9px] text-[13px] text-[var(--ab-ink)]">
                  INR (₹0 free-tier governed)
                </div>
              </div>
            </div>

            {user.role === 'admin' ? (
              <div className="pt-1">
                <button
                  type="submit"
                  className="rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-[14px] py-[10px] text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] transition cursor-pointer"
                >
                  Save changes
                </button>
              </div>
            ) : (
              <p className="text-[11px] text-[var(--ab-ink-muted)]">Admin role required to update global preferences.</p>
            )}
          </form>

          {/* Right Column: Interactive Scoring Model */}
          <div className="lg:col-span-5 space-y-[13px]">{scoringModelCard}</div>

          {/* Onboarding Seed Card */}
          <div className="lg:col-span-12 bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-[19px] font-bold text-[var(--ab-ink)]">Onboarding seed</h2>
                <p className="text-[12px] text-[var(--ab-ink-muted)]">
                  Seed launch markets, priority disciplines, and preferred partnership types in one click.
                </p>
              </div>
              {user.role === 'admin' && (
                <button
                  type="button"
                  onClick={handleApplyOnboardingSeed}
                  className="rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-[13px] py-[8px] text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] cursor-pointer"
                >
                  Apply onboarding seed
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[12px]">
              <div className="space-y-1.5">
                <p className="font-semibold text-[var(--ab-ink)]">Launch cities</p>
                <div className="flex flex-wrap gap-1.5">
                  {DEFAULT_CITIES.map((c) => {
                    const active = seedCities.includes(c);
  return (
                      <button
                        key={c}
                        type="button"
                        disabled={user.role !== 'admin'}
                        onClick={() => toggleString(seedCities, c, setSeedCities)}
                        className={`px-2.5 py-1 rounded-[5px] border text-[11px] font-semibold cursor-pointer ${
                          active
                            ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] border-[var(--ab-btn-primary-bg)]'
                            : 'bg-[var(--ab-surface-subtle)] text-[var(--ab-ink-muted)] border-[var(--ab-border)]'
                        }`}
                      >
                        {c}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="font-semibold text-[var(--ab-ink)]">Priority disciplines</p>
                <div className="flex flex-wrap gap-1.5">
                  {DEFAULT_CATEGORIES.map((cat) => {
                    const active = seedCategories.includes(cat);
  return (
                      <button
                        key={cat}
                        type="button"
                        disabled={user.role !== 'admin'}
                        onClick={() => toggleString(seedCategories, cat, setSeedCategories)}
                        className={`px-2 py-1 rounded-[5px] border text-[11px] font-semibold cursor-pointer ${
                          active
                            ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] border-[var(--ab-btn-primary-bg)]'
                            : 'bg-[var(--ab-surface-subtle)] text-[var(--ab-ink-muted)] border-[var(--ab-border)]'
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="font-semibold text-[var(--ab-ink)]">Priority opportunity types</p>
                <div className="flex flex-wrap gap-1.5">
                  {OPPORTUNITY_TYPES.map((t) => {
                    const active = seedOppTypes.includes(t);
  return (
                      <button
                        key={t}
                        type="button"
                        disabled={user.role !== 'admin'}
                        onClick={() => toggleOppType(t)}
                        className={`px-2 py-1 rounded-[5px] border text-[11px] font-semibold cursor-pointer ${
                          active
                            ? 'bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] border-[var(--ab-btn-primary-bg)]'
                            : 'bg-[var(--ab-surface-subtle)] text-[var(--ab-ink-muted)] border-[var(--ab-border)]'
                        }`}
                      >
                        {formatLabel(t)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quota Governor Tab */}
      {activeTab === 'quota' && (
        <div className="max-w-xl">{scoringModelCard}</div>
      )}
      {(activeTab === 'quota' || activeTab === 'workspace') && quota && (
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[12px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-[19px] font-bold text-[var(--ab-ink)]">
                Daily UTC Quota Governor ({quota.date_utc})
              </h2>
              <p className="text-[12px] text-[var(--ab-ink-muted)]">
                &lt;60% normal · 60–80% defer low-priority sources · &gt;80% stop crawler &amp; preserve 20% staff
                reserve until {formatIstDateTime(quota.resets_at_utc)}
              </p>
            </div>
            <QuotaPill state={quota.overall_state} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
            {Object.values(quota.metrics).map((m) => {
              const pct = Math.min(100, m.ratio * 100);
              const barColor =
                m.state === 'protect_reserve'
                  ? 'bg-[#b35c50]'
                  : m.state === 'defer_low_priority'
                    ? 'bg-[#b89763]'
                    : 'bg-[var(--ab-accent)]';
  return (
                <div
                  key={m.metric}
                  className="rounded-[8px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-[var(--ab-ink)]">{formatLabel(m.metric)}</span>
                    <span className="text-[var(--ab-ink-muted)]">{pct.toFixed(1)}%</span>
                  </div>
                  <div className="w-full h-[5px] rounded-[3px] bg-[var(--ab-track)] overflow-hidden">
                    <div className={`h-full ${barColor}`} style={{ width: `${Math.max(3, pct)}%` }} />
                  </div>
                  <div className="flex justify-between text-[11px] text-[var(--ab-ink-muted)]">
                    <span>{m.used.toLocaleString()} used</span>
                    <span>{m.limit.toLocaleString()} cap</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Team Access Allowlist Card */}
      {(activeTab === 'team' || activeTab === 'workspace') && (
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[12px]">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-[19px] font-bold text-[var(--ab-ink)]">Team access (email allowlist)</h2>
            <StatusPill label="OAuth + allowlist" tone="neutral" />
          </div>

          {user.role !== 'admin' ? (
            <p className="text-[12px] text-[var(--ab-ink-muted)]">
              Signed in as <strong>{user.role}</strong>. Team allowlist changes require the Admin role.
            </p>
          ) : (
            <>
              <form onSubmit={handleAddUser} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="staff@airborn.in"
                  className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
                />
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Full name"
                  className="rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)]"
                />
                <div className="flex gap-2">
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as UserRole)}
                    className="flex-1 rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-2.5 py-2 text-[12px] text-[var(--ab-ink)]"
                  >
                    <option value="planner">Planner</option>
                    <option value="viewer">Viewer</option>
                    <option value="admin">Admin</option>
                  </select>
                  <button
                    type="submit"
                    className="rounded-[6px] bg-[var(--ab-surface)] border border-[var(--ab-border-control)] hover:bg-[var(--ab-surface-subtle)] px-3.5 py-2 text-[12px] font-semibold text-[var(--ab-ink)] cursor-pointer"
                  >
                    + Invite member
                  </button>
                </div>
              </form>

              <div className="divide-y divide-[var(--ab-border)]">
                {users.map((u) => (
                  <div key={u.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="bg-[var(--ab-avatar-bg)] rounded-[5px] px-[8px] py-[6px] text-[11px] font-semibold text-[var(--ab-avatar-text)] shrink-0">
                        {getInitials(u.name)}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[var(--ab-ink)] truncate">{u.name}</div>
                        <div className="text-[11px] text-[var(--ab-ink-muted)] truncate">{u.email}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="hidden sm:inline text-[11px] text-[var(--ab-ink-faint)]">
                        {u.last_login_at ? formatIstDateTime(u.last_login_at) : 'Never signed in'}
                      </span>
                      <RoleBadge role={u.role} />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* D1 Security Audit Ledger */}
      {activeTab === 'audit' && (
        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-[17px] space-y-[12px]">
          <h2 className="font-display text-[19px] font-bold text-[var(--ab-ink)]">D1 security audit ledger</h2>
          {user.role !== 'admin' ? (
            <p className="text-[12px] text-[var(--ab-ink-muted)]">Audit logs require the Admin role.</p>
          ) : (
            <div className="divide-y divide-[var(--ab-border)] text-[12px]">
              {logs.map((log) => (
                <div key={log.id} className="py-2.5 flex items-start justify-between gap-3">
                  <div>
                    <span className="font-mono font-semibold text-[var(--ab-ink)]">{log.action}</span>
                    <div className="text-[11px] text-[var(--ab-ink-muted)]">
                      Actor: {log.actor_email ?? 'anonymous'} · Target: {log.target_type} ({log.target_id ?? '—'})
                    </div>
                  </div>
                  <span className="text-[11px] text-[var(--ab-ink-faint)] shrink-0">{formatIstDateTime(log.created_at)}</span>
                </div>
              ))}
              {logs.length === 0 && <div className="text-[var(--ab-ink-muted)] py-4">No audit events recorded yet.</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
