import type { EvidenceClass, PriorityBand, QuotaState, UserRole } from '@airborn/shared';

export type FigmaStatusTone = 'positive' | 'review' | 'neutral' | 'critical';

export function StatusPill({
  label,
  tone = 'positive',
}: {
  label: string;
  tone?: FigmaStatusTone;
}) {
  const styles: Record<FigmaStatusTone, string> = {
    positive: 'bg-[var(--ab-badge-pos-bg)] text-[var(--ab-badge-pos-text)]',
    review: 'bg-[var(--ab-badge-rev-bg)] text-[var(--ab-badge-rev-text)]',
    neutral: 'bg-[var(--ab-badge-neu-bg)] text-[var(--ab-badge-neu-text)]',
    critical: 'bg-[var(--ab-badge-crit-bg)] text-[var(--ab-badge-crit-text)]',
  };
  return (
    <span
      className={`inline-flex items-center px-[8px] py-[4px] rounded-[4px] text-[12px] leading-[16px] font-semibold whitespace-nowrap ${styles[tone]}`}
    >
      {label}
    </span>
  );
}

export function ScorePill({ score, band }: { score: number; band: PriorityBand }) {
  const rounded = Math.round(score);
  const tone: FigmaStatusTone = band === 'P1' ? 'positive' : band === 'P2' ? 'review' : 'neutral';
  return <StatusPill label={`${rounded} / 100`} tone={tone} />;
}

export function PriorityBadge({ band }: { band: PriorityBand }) {
  const map: Record<PriorityBand, { label: string; tone: FigmaStatusTone }> = {
    P1: { label: 'P1 · High fit', tone: 'positive' },
    P2: { label: 'P2 · Strong fit', tone: 'review' },
    P3: { label: 'P3 · Monitor', tone: 'neutral' },
    P4: { label: 'P4 · Low fit', tone: 'neutral' },
  };
  const item = map[band];
  return <StatusPill label={item.label} tone={item.tone} />;
}

export function EvidenceClassBadge({ evidenceClass }: { evidenceClass: EvidenceClass }) {
  const map: Record<EvidenceClass, { label: string; tone: FigmaStatusTone }> = {
    confirmed_availability: { label: 'Confirmed availability', tone: 'positive' },
    potential_opportunity: { label: 'Potential opportunity', tone: 'review' },
    historical_sponsorship_evidence: { label: 'Historical sponsor evidence', tone: 'neutral' },
    no_information: { label: 'No sponsor info yet', tone: 'neutral' },
  };
  const item = map[evidenceClass] ?? map.no_information;
  return <StatusPill label={item.label} tone={item.tone} />;
}

export function ForecastBadge() {
  return <StatusPill label="Forecast (inferred)" tone="review" />;
}

export function NeedsVerificationBadge({ label = 'Needs verification' }: { label?: string }) {
  return <StatusPill label={label} tone="review" />;
}

export function QuotaPill({ state, ratio }: { state: QuotaState; ratio?: number }) {
  const pct = ratio !== undefined ? ` · ${(ratio * 100).toFixed(1)}% writes` : '';
  if (state === 'protect_reserve') {
    return <StatusPill label={`Quota reserve protected${pct}`} tone="critical" />;
  }
  if (state === 'defer_low_priority') {
    return <StatusPill label={`Quota 60–80% defer${pct}`} tone="review" />;
  }
  return <StatusPill label={`Quota healthy${pct}`} tone="positive" />;
}

export function RoleBadge({ role }: { role: UserRole }) {
  const tone: FigmaStatusTone = role === 'admin' ? 'positive' : role === 'planner' ? 'review' : 'neutral';
  const label = role.charAt(0).toUpperCase() + role.slice(1);
  return <StatusPill label={label} tone={tone} />;
}

const EDITORIAL_PHOTOS = [
  '/assets/photo-trail.png',
  '/assets/photo-trek2.png',
  '/assets/photo-hike.png',
  '/assets/photo-trek3.png',
] as const;

export function pickEditorialPhoto(seedKey: string, categories: string[] = []): string {
  const lowerCats = categories.join(' ').toLowerCase();
  if (lowerCats.includes('functional') || lowerCats.includes('fitness')) {
    return '/assets/photo-trek3.png';
  }
  if (lowerCats.includes('cycling') || lowerCats.includes('endurance')) {
    return '/assets/photo-trek2.png';
  }
  let hash = 0;
  for (let i = 0; i < seedKey.length; i++) {
    hash = (hash * 31 + seedKey.charCodeAt(i)) >>> 0;
  }
  return EDITORIAL_PHOTOS[hash % EDITORIAL_PHOTOS.length]!;
}

export function getInitials(name: string): string {
  const parts = name
    .replace(/\([^)]*\)/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'AB';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}
