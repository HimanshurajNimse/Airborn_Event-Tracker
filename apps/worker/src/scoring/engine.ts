import { DEFAULT_SCORING_WEIGHTS, type PriorityBand, type ScoringWeightsConfig } from '@airborn/shared';
import { sha256Hex } from '../lib/crypto';

export interface ScoreInputContext {
  eventId: string;
  city: string;
  categories: string[];
  title: string;
  descriptionExtract: string | null;
  status: string;
  completenessRatio: number;
  sourceCount: number;
  verificationStatus: string;
  startAtUtc: string | null;
  registrationDeadlineUtc: string | null;
  organizerCredibility: number | null;
  organizerHasContact: boolean;
  opportunities: Array<{
    opportunity_type: string;
    evidence_class: string;
    confidence: number;
    verification_status?: string;
  }>;
  feedbackSignals: Array<{
    numeric_weight: number;
    created_at: string;
  }>;
  categoryFeedbackSignals?: Array<{
    numeric_weight: number;
    created_at: string;
  }>;
  scoringWeights?: ScoringWeightsConfig;
  configuredCities: string[];
  priorityCategories: string[];
  priorityOpportunityTypes: string[];
  brandKeywords: string[];
}

export interface ComputedEventScore {
  relevance_score: number;
  sponsorship_score: number;
  quality_score: number;
  overall_score: number;
  confidence_score: number;
  priority_band: PriorityBand;
  needs_verification: boolean;
  inputs_hash: string;
  scoring_version: string;
  breakdown: {
    relevance_components: Record<string, number>;
    sponsorship_components: Record<string, number>;
    positive_signals: string[];
    negative_signals: string[];
    missing_information: string[];
  };
}

export function toPriorityBand(overall: number): PriorityBand {
  if (overall >= 75) return 'P1';
  if (overall >= 55) return 'P2';
  if (overall >= 30) return 'P3';
  return 'P4';
}

/**
 * Deterministic, explainable PRD Section 10 Scoring Engine.
 * Overall = 0.6 * R + 0.4 * S (no double-counting sponsorship inside R).
 * Missing data lowers Confidence C rather than silently scoring as bad.
 */
export async function computeDeterministicScore(
  ctx: ScoreInputContext,
  now = new Date(),
): Promise<ComputedEventScore> {
  const weights = ctx.scoringWeights ?? DEFAULT_SCORING_WEIGHTS;
  const categorySignals = ctx.categoryFeedbackSignals ?? [];
  const positives: string[] = [];
  const negatives: string[] = [];
  const missing: string[] = [];

  // 1. Planner Interest via Bayesian shrinkage: (50*k + sum(decayed_signals)) / (k + effectiveN)
  // Category-level signals use 0.3x dampening so one rejection never collapses an entire category.
  const k = weights.shrinkageK;
  let weightedSignalSum = 0;
  let effectiveN = 0;
  for (const fb of ctx.feedbackSignals) {
    const ageDays = Math.max(0, (now.getTime() - new Date(fb.created_at).getTime()) / 86_400_000);
    const decay = Math.exp(-ageDays / 90);
    weightedSignalSum += fb.numeric_weight * decay;
    effectiveN += decay;
  }
  for (const cfb of categorySignals) {
    const ageDays = Math.max(0, (now.getTime() - new Date(cfb.created_at).getTime()) / 86_400_000);
    const decay = Math.exp(-ageDays / 90) * 0.3;
    weightedSignalSum += cfb.numeric_weight * decay;
    effectiveN += decay;
  }
  const totalFeedbackCount = ctx.feedbackSignals.length + categorySignals.length;
  const plannerInterest0to100 = Math.max(0, Math.min(100, (50 * k + weightedSignalSum) / (k + effectiveN)));
  if (totalFeedbackCount > 0 && plannerInterest0to100 >= 58) {
    positives.push(`Positive team feedback blend (${plannerInterest0to100.toFixed(0)}/100)`);
  } else if (totalFeedbackCount > 0 && plannerInterest0to100 <= 42) {
    negatives.push(`Muted team feedback blend (${plannerInterest0to100.toFixed(0)}/100)`);
  }

  // 2. Brand Fit (categories + brand keywords)
  const matchedPriorityCats = ctx.categories.filter((c) =>
    ctx.priorityCategories.some((p) => p.toLowerCase() === c.toLowerCase()),
  );
  const haystack = `${ctx.title} ${ctx.descriptionExtract ?? ''}`.toLowerCase();
  const matchedKeywords = ctx.brandKeywords.filter((kw) => haystack.includes(kw.toLowerCase()));
  const brandFit0to100 = Math.min(
    100,
    (matchedPriorityCats.length > 0 ? 68 : 30) + Math.min(32, matchedKeywords.length * 8),
  );
  if (matchedPriorityCats.length > 0) {
    positives.push(`Core category fit: ${matchedPriorityCats.join(', ')}`);
  }

  // 3. Audience Relevance
  const highCommunityCats = ['Running', 'Trail running', 'Functional fitness', 'Cycling', 'Endurance', 'Community'];
  const audience0to100 = ctx.categories.some((c) => highCommunityCats.includes(c)) ? 85 : 50;

  // 4. Location Fit (Nashik, Mumbai, Pune configured cities)
  const cityConfigured = ctx.configuredCities.some((c) => c.toLowerCase() === ctx.city.toLowerCase());
  const location0to100 = cityConfigured ? 100 : 25;
  if (cityConfigured) {
    positives.push(`Target city: ${ctx.city}`);
  } else {
    negatives.push(`Outside launch cities (${ctx.city})`);
  }

  // 5. Organizer Credibility (neutral 50 if unknown; missing lowers confidence, not score)
  let organizer0to100 = 50;
  if (ctx.organizerCredibility !== null && ctx.organizerCredibility !== undefined) {
    organizer0to100 = Math.max(0, Math.min(100, ctx.organizerCredibility));
  } else {
    missing.push('Organizer credibility score not yet established');
  }

  const relevanceComponents = {
    planner_interest: Number(((plannerInterest0to100 / 100) * weights.relevance.plannerInterest).toFixed(1)),
    brand_fit: Number(((brandFit0to100 / 100) * weights.relevance.brandFit).toFixed(1)),
    audience_relevance: Number(((audience0to100 / 100) * weights.relevance.audienceRelevance).toFixed(1)),
    location: Number(((location0to100 / 100) * weights.relevance.location).toFixed(1)),
    organizer_credibility: Number(((organizer0to100 / 100) * weights.relevance.organizerCredibility).toFixed(1)),
  };
  const R = Number(
    Object.values(relevanceComponents)
      .reduce((acc, v) => acc + v, 0)
      .toFixed(1),
  );

  // Sponsorship Opportunity S (exclude rejected false-positive evidence records)
  const activeOpportunities = ctx.opportunities.filter((o) => o.verification_status !== 'rejected');
  let bestEvidence0to100 = 15; // no_information baseline
  let bestTypeFit0to100 = 40;
  if (activeOpportunities.length === 0) {
    missing.push('No verified sponsorship evidence extracted yet');
  } else {
    for (const opp of activeOpportunities) {
      const classScore =
        opp.evidence_class === 'confirmed_availability'
          ? 100
          : opp.evidence_class === 'potential_opportunity'
            ? 70
            : opp.evidence_class === 'historical_sponsorship_evidence'
              ? 55
              : 15;
      bestEvidence0to100 = Math.max(bestEvidence0to100, classScore * (Math.max(50, opp.confidence) / 100));
      const isPriorityType = ctx.priorityOpportunityTypes.includes(opp.opportunity_type);
      bestTypeFit0to100 = Math.max(bestTypeFit0to100, isPriorityType ? 95 : 65);
    }
    if (activeOpportunities.some((o) => o.evidence_class === 'confirmed_availability')) {
      positives.push('Confirmed open sponsorship package on source page');
    } else if (activeOpportunities.some((o) => o.evidence_class === 'historical_sponsorship_evidence')) {
      positives.push('Documented historical sponsor activity');
    }
  }

  const contactability0to100 = ctx.organizerHasContact ? 95 : 35;
  if (ctx.organizerHasContact) {
    positives.push('Verified public business contact channel available');
  } else {
    missing.push('Organizer public business email/phone missing');
  }

  let timing0to100 = 60;
  if (ctx.startAtUtc) {
    const daysOut = (new Date(ctx.startAtUtc).getTime() - now.getTime()) / 86_400_000;
    if (daysOut < 0) {
      timing0to100 = 10;
      negatives.push('Event date has already passed');
    } else if (daysOut >= 21 && daysOut <= 150) {
      timing0to100 = 95;
      positives.push(`Actionable sponsorship lead window (${Math.round(daysOut)} days out)`);
    } else if (daysOut < 21) {
      timing0to100 = 45;
      negatives.push(`Tight lead window (${Math.round(daysOut)} days left)`);
    } else {
      timing0to100 = 75;
    }
  } else {
    missing.push('Confirmed start date missing');
  }

  const sponsorshipComponents = {
    evidence_strength: Number(((bestEvidence0to100 / 100) * weights.sponsorship.evidenceStrength).toFixed(1)),
    opportunity_type_fit: Number(((bestTypeFit0to100 / 100) * weights.sponsorship.opportunityTypeFit).toFixed(1)),
    contactability: Number(((contactability0to100 / 100) * weights.sponsorship.contactability).toFixed(1)),
    timing_lead_time: Number(((timing0to100 / 100) * weights.sponsorship.timingLeadTime).toFixed(1)),
  };
  const S = Number(
    Object.values(sponsorshipComponents)
      .reduce((acc, v) => acc + v, 0)
      .toFixed(1),
  );

  // Event Quality Q
  const verificationBonus =
    ctx.verificationStatus === 'verified' ? 25 : ctx.verificationStatus === 'organizer_submitted' ? 18 : 8;
  const Q = Number(
    Math.min(100, ctx.completenessRatio * 55 + Math.min(20, ctx.sourceCount * 10) + verificationBonus).toFixed(1),
  );

  // Overall = 0.6 * R + 0.4 * S
  const overall = Number((weights.overallBlend.relevance * R + weights.overallBlend.sponsorship * S).toFixed(1));
  const band = toPriorityBand(overall);

  // Confidence C: share of backed features weighted by verification & forecast status
  let backedFeatures = 2; // title + city always present
  const totalFeatures = 7;
  if (ctx.startAtUtc && ctx.status !== 'forecast_inferred') backedFeatures += 1;
  if (ctx.organizerCredibility !== null) backedFeatures += 1;
  if (ctx.organizerHasContact) backedFeatures += 1;
  if (activeOpportunities.length > 0) backedFeatures += 1;
  if (ctx.completenessRatio >= 0.8) backedFeatures += 1;

  let confidence = (backedFeatures / totalFeatures) * 100;
  if (ctx.status === 'forecast_inferred') {
    confidence = Math.min(confidence, 58);
    missing.push('Forecast (inferred) edition — awaiting official 2027 organizer announcement');
  }
  if (ctx.verificationStatus === 'needs_verification') {
    confidence = Math.min(confidence, 55);
    negatives.push('Conflicting field values across sources require planner check');
  }
  const C = Number(Math.max(10, Math.min(100, confidence)).toFixed(1));
  const needsVerification = (band === 'P1' || band === 'P2') && C < weights.lowConfidenceThreshold;

  const inputsFingerprint = JSON.stringify({
    v: weights.version,
    weights: {
      overallBlend: weights.overallBlend,
      relevance: weights.relevance,
      sponsorship: weights.sponsorship,
      shrinkageK: weights.shrinkageK,
      lowConfidenceThreshold: weights.lowConfidenceThreshold,
    },
    R,
    S,
    Q,
    C,
    status: ctx.status,
    fbCount: ctx.feedbackSignals.length,
    catFbCount: categorySignals.length,
    activeOppCount: activeOpportunities.length,
  });
  const inputsHash = (await sha256Hex(inputsFingerprint)).slice(0, 24);

  return {
    relevance_score: R,
    sponsorship_score: S,
    quality_score: Q,
    overall_score: overall,
    confidence_score: C,
    priority_band: band,
    needs_verification: needsVerification,
    inputs_hash: inputsHash,
    scoring_version: weights.version,
    breakdown: {
      relevance_components: relevanceComponents,
      sponsorship_components: sponsorshipComponents,
      positive_signals: positives,
      negative_signals: negatives,
      missing_information: missing,
    },
  };
}
