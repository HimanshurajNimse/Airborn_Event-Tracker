import {
  FREE_TIER_DAILY_LIMITS,
  QUOTA_METRICS,
  QUOTA_THRESHOLDS,
  type QuotaMetric,
  type QuotaState,
} from '@airborn/shared';

export interface MetricQuotaStatus {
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
  metrics: Record<QuotaMetric, MetricQuotaStatus>;
}

export function getUtcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getNextUtcMidnightIso(date = new Date()): string {
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, 0, 0, 0));
  return next.toISOString();
}

export function classifyQuotaRatio(ratio: number): QuotaState {
  if (ratio >= QUOTA_THRESHOLDS.DEFER_MAX_RATIO) {
    return 'protect_reserve';
  }
  if (ratio >= QUOTA_THRESHOLDS.NORMAL_MAX_RATIO) {
    return 'defer_low_priority';
  }
  return 'normal';
}

export async function getQuotaSnapshot(db: D1Database, now = new Date()): Promise<QuotaSnapshot> {
  const dateUtc = getUtcDateKey(now);
  const rows = await db
    .prepare('SELECT metric, used_count, daily_limit FROM quota_ledger WHERE date_utc = ?')
    .bind(dateUtc)
    .all<{ metric: QuotaMetric; used_count: number; daily_limit: number }>();

  const rowMap = new Map<QuotaMetric, { used: number; limit: number }>();
  for (const r of rows.results ?? []) {
    rowMap.set(r.metric, { used: r.used_count, limit: r.daily_limit });
  }

  const metrics = {} as Record<QuotaMetric, MetricQuotaStatus>;
  let worstState: QuotaState = 'normal';

  for (const metric of QUOTA_METRICS) {
    const entry = rowMap.get(metric);
    const limit = entry?.limit ?? FREE_TIER_DAILY_LIMITS[metric];
    const used = entry?.used ?? 0;
    const ratio = limit > 0 ? used / limit : 1;
    const state = classifyQuotaRatio(ratio);

    if (state === 'protect_reserve') {
      worstState = 'protect_reserve';
    } else if (state === 'defer_low_priority' && worstState === 'normal') {
      worstState = 'defer_low_priority';
    }

    metrics[metric] = {
      metric,
      used,
      limit,
      remaining: Math.max(0, limit - used),
      ratio: Number(ratio.toFixed(4)),
      state,
    };
  }

  return {
    date_utc: dateUtc,
    resets_at_utc: getNextUtcMidnightIso(now),
    overall_state: worstState,
    metrics,
  };
}

export async function recordQuotaUsage(
  db: D1Database,
  increments: Partial<Record<QuotaMetric, number>>,
  now = new Date(),
): Promise<void> {
  const dateUtc = getUtcDateKey(now);
  const nowIso = now.toISOString();
  const statements: D1PreparedStatement[] = [];

  for (const [metricKey, delta] of Object.entries(increments)) {
    const metric = metricKey as QuotaMetric;
    if (!delta || delta <= 0) continue;
    const limit = FREE_TIER_DAILY_LIMITS[metric];
    statements.push(
      db
        .prepare(
          `INSERT INTO quota_ledger (date_utc, metric, used_count, daily_limit, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(date_utc, metric) DO UPDATE SET
             used_count = quota_ledger.used_count + excluded.used_count,
             updated_at = excluded.updated_at`,
        )
        .bind(dateUtc, metric, Math.ceil(delta), limit, nowIso),
    );
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }
}

export interface IngestGateDecision {
  allowed: boolean;
  deferLowPriorityOnly: boolean;
  httpStatus: 200 | 202 | 429;
  code: 'OK' | 'DEFER_LOW_PRIORITY' | 'RESERVE_PROTECTED';
  message: string;
}

/**
 * PRD Section 14 Mandatory Quota Governor rules for crawler writes:
 * - Under 60%: Normal operation
 * - 60–80%: Crawler defers low-priority sources; digest and non-urgent alerts delayed
 * - Above 80%: Crawler stops; reserve at least 20% of writes for user actions and P1 alerts
 */
export function evaluateCrawlerWriteGate(snapshot: QuotaSnapshot): IngestGateDecision {
  const writes = snapshot.metrics.d1_writes;
  if (writes.state === 'protect_reserve') {
    return {
      allowed: false,
      deferLowPriorityOnly: false,
      httpStatus: 429,
      code: 'RESERVE_PROTECTED',
      message: `Daily D1 writes at ${(writes.ratio * 100).toFixed(1)}% (${writes.used}/${writes.limit}). Crawler writes paused above 80% to protect the 20% user-action and P1-alert reserve until ${snapshot.resets_at_utc}.`,
    };
  }
  if (writes.state === 'defer_low_priority') {
    return {
      allowed: true,
      deferLowPriorityOnly: true,
      httpStatus: 202,
      code: 'DEFER_LOW_PRIORITY',
      message: `Daily D1 writes at ${(writes.ratio * 100).toFixed(1)}%. Low-priority sources deferred (60–80% band); high-priority sources accepted.`,
    };
  }
  return {
    allowed: true,
    deferLowPriorityOnly: false,
    httpStatus: 200,
    code: 'OK',
    message: 'Normal operation (<60% daily D1 write quota used).',
  };
}

export function canConsumeNeurons(snapshot: QuotaSnapshot, requestedNeurons = 50): boolean {
  const neurons = snapshot.metrics.neurons;
  return neurons.state !== 'protect_reserve' && neurons.remaining >= requestedNeurons;
}
