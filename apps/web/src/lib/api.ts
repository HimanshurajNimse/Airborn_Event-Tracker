import type { EvidenceClass, FeedbackSignal, PriorityBand, QuotaMetric, QuotaState, UserRole } from '@airborn/shared';

let inMemoryCsrfToken: string | null = null;

export function setCsrfToken(token: string | null) {
  inMemoryCsrfToken = token;
}

export function getCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export interface ApiUser {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  role: UserRole;
}

export interface QuotaMetricItem {
  metric: QuotaMetric;
  used: number;
  limit: number;
  remaining: number;
  ratio: number;
  state: QuotaState;
}

export interface QuotaSnapshot {
  date_utc: string;
  resets_at_utc: string;
  overall_state: QuotaState;
  metrics: Record<QuotaMetric, QuotaMetricItem>;
}

export interface FeedbackEntry {
  id: string;
  signal: FeedbackSignal;
  reason: string | null;
  created_at: string;
}

export interface SponsorshipOpportunityRow {
  id: string;
  event_id: string;
  event_title: string;
  city: string;
  start_at_utc: string | null;
  event_status: string;
  categories: string[];
  organizer_id: string | null;
  organizer_name: string | null;
  opportunity_type: string;
  evidence_class: EvidenceClass;
  evidence_text: string;
  source_url: string;
  historical_sponsors: string[];
  confidence: number;
  verification_status: 'unverified' | 'verified' | 'rejected' | 'organizer_submitted';
  verified_by: string | null;
  overall_score: number;
  priority_band: PriorityBand;
  confidence_score: number;
}

export interface SponsorshipSummary {
  total: number;
  confirmed_availability: number;
  potential_opportunity: number;
  historical_sponsorship_evidence: number;
  verified_count: number;
  unverified_count: number;
  rejected_count: number;
}

export interface OrganizerDirectoryRow {
  id: string;
  name: string;
  website_url: string | null;
  public_business_email: string | null;
  public_business_phone: string | null;
  phone_source_url: string | null;
  phone_permitted_whatsapp: boolean;
  city: string | null;
  credibility_score: number | null;
  retention_expires_at: string | null;
  event_count: number;
  linked_events: Array<{
    event_id: string;
    title: string;
    city: string;
    start_at_utc: string | null;
    status: string;
  }>;
  historical_sponsors: string[];
}

export interface ScoredEvent {
  id: string;
  external_key: string;
  cluster_id: string | null;
  series_id: string | null;
  title: string;
  description_extract: string | null;
  city: string;
  venue_name: string | null;
  address: string | null;
  start_at_utc: string | null;
  end_at_utc: string | null;
  registration_opens_at_utc: string | null;
  registration_deadline_utc: string | null;
  status: 'confirmed' | 'forecast_inferred' | 'cancelled' | 'completed';
  is_conflicting: boolean;
  primary_url: string;
  registration_url: string | null;
  completeness_ratio: number;
  source_count: number;
  verification_status: string;
  last_verified_at: string | null;
  categories: string[];
  organizer: {
    organizer_id: string;
    name: string;
    credibility_score: number | null;
    public_business_email: string | null;
    public_business_phone: string | null;
    phone_permitted_whatsapp: number;
  } | null;
  opportunities: Array<{
    id: string;
    opportunity_type: string;
    evidence_class: EvidenceClass;
    evidence_text: string;
    source_url: string;
    historical_sponsors_json?: string;
    confidence: number;
    verification_status: string;
    verified_by?: string | null;
  }>;
  feedback_summary?: {
    count: number;
    latest_signal: FeedbackSignal | null;
    recent: FeedbackEntry[];
  };
  recommendation_reasons?: string[];
  score: {
    relevance_score: number;
    sponsorship_score: number;
    quality_score: number;
    overall_score: number;
    confidence_score: number;
    priority_band: PriorityBand;
    needs_verification: boolean;
    scoring_version: string;
    breakdown: {
      relevance_components: Record<string, number>;
      sponsorship_components: Record<string, number>;
      positive_signals: string[];
      negative_signals: string[];
      missing_information: string[];
    };
  };
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (init.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && inMemoryCsrfToken) {
    headers.set('X-CSRF-Token', inMemoryCsrfToken);
  }

  const cacheKey = `airborn_offline_cache_${path}`;
  try {
    const res = await fetch(path, {
      ...init,
      headers,
      credentials: 'include',
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: string } };
    if (!res.ok) {
      throw new Error(json?.error?.message || `Request failed (${res.status})`);
    }
    if (method === 'GET') {
      try {
        sessionStorage.setItem(cacheKey, JSON.stringify(json));
      } catch {
        // Ignore storage quota errors
      }
    }
    return json;
  } catch (err) {
    if (method === 'GET' && !navigator.onLine) {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) return JSON.parse(cached) as T;
    }
    throw err;
  }
}

/**
 * PRD Section 6: UTC storage, IST (Asia/Kolkata) display.
 */
export function formatIstDate(utcIso: string | null | undefined): string {
  if (!utcIso) return 'Date not announced';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(utcIso));
  } catch {
    return utcIso;
  }
}

export function formatIstDateTime(utcIso: string | null | undefined): string {
  if (!utcIso) return '—';
  try {
    return (
      new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).format(new Date(utcIso)) + ' IST'
    );
  } catch {
    return utcIso;
  }
}

export function formatLabel(slug: string): string {
  return slug
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
