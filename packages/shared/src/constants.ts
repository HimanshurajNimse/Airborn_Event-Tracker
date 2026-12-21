export const USER_ROLES = ['admin', 'planner', 'viewer'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const DEFAULT_CITIES = ['Nashik', 'Mumbai', 'Pune'] as const;

export const DEFAULT_CATEGORIES = [
  'Running',
  'Trail running',
  'Functional fitness',
  'Fitness',
  'Cycling',
  'Endurance',
  'Community',
  'Other',
] as const;

export const OPPORTUNITY_TYPES = [
  'title_sponsor',
  'apparel_partner',
  'merchandise_partner',
  'fitness_partner',
  'community_partner',
  'associate_sponsor',
  'product_sampling',
  'expo_stall',
  'brand_activation',
  'giveaways',
  'volunteer_apparel',
  'prize_partnerships',
] as const;
export type OpportunityType = (typeof OPPORTUNITY_TYPES)[number];

export const EVIDENCE_CLASSES = [
  'confirmed_availability',
  'potential_opportunity',
  'historical_sponsorship_evidence',
  'no_information',
] as const;
export type EvidenceClass = (typeof EVIDENCE_CLASSES)[number];

export const PIPELINE_STAGES = [
  'identified',
  'researching',
  'contacted',
  'in_talks',
  'proposal_sent',
  'won',
  'lost',
  'not_now',
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const OUTREACH_CHANNELS = [
  'email',
  'whatsapp_click_to_chat',
  'phone',
  'form',
  'in_person',
] as const;
export type OutreachChannel = (typeof OUTREACH_CHANNELS)[number];

export const PITCH_TEMPLATES = [
  'apparel_partner_intro',
  'merchandise_finisher_kit',
  'community_activation',
  'title_or_associate_inquiry',
] as const;
export type PitchTemplateKey = (typeof PITCH_TEMPLATES)[number];

export const PRIORITY_BANDS = ['P1', 'P2', 'P3', 'P4'] as const;
export type PriorityBand = (typeof PRIORITY_BANDS)[number];

export const QUOTA_METRICS = [
  'd1_reads',
  'd1_writes',
  'workers_requests',
  'neurons',
  'telegram_sends',
] as const;
export type QuotaMetric = (typeof QUOTA_METRICS)[number];

/**
 * Verified Free-Tier Daily Allowances (PRD Section 5 & Section 14)
 */
export const FREE_TIER_DAILY_LIMITS: Record<QuotaMetric, number> = {
  d1_reads: 5_000_000,
  d1_writes: 100_000,
  workers_requests: 100_000,
  neurons: 10_000,
  telegram_sends: 1_000,
};

export const QUOTA_THRESHOLDS = {
  NORMAL_MAX_RATIO: 0.6, // Under 60%: normal operation
  DEFER_MAX_RATIO: 0.8,  // 60–80%: defer low-priority sources & non-urgent alerts; >80%: crawler stops, 20% reserved for users & P1
} as const;

export type QuotaState = 'normal' | 'defer_low_priority' | 'protect_reserve';

export const FEEDBACK_SIGNAL_WEIGHTS = {
  high_priority: 98,
  interested: 85,
  already_known: 55,
  not_relevant: 18,
  bad_data: 10,
} as const;
export type FeedbackSignal = keyof typeof FEEDBACK_SIGNAL_WEIGHTS;

export interface ScoringWeightsConfig {
  version: string;
  overallBlend: {
    relevance: number;
    sponsorship: number;
  };
  relevance: {
    plannerInterest: number;
    brandFit: number;
    audienceRelevance: number;
    location: number;
    organizerCredibility: number;
  };
  sponsorship: {
    evidenceStrength: number;
    opportunityTypeFit: number;
    contactability: number;
    timingLeadTime: number;
  };
  shrinkageK: number;
  lowConfidenceThreshold: number;
}

export const DEFAULT_SCORING_WEIGHTS: ScoringWeightsConfig = {
  version: 'v1.1.0',
  overallBlend: {
    relevance: 0.6,
    sponsorship: 0.4,
  },
  relevance: {
    plannerInterest: 30,
    brandFit: 25,
    audienceRelevance: 20,
    location: 15,
    organizerCredibility: 10,
  },
  sponsorship: {
    evidenceStrength: 40,
    opportunityTypeFit: 25,
    contactability: 20,
    timingLeadTime: 15,
  },
  shrinkageK: 5,
  lowConfidenceThreshold: 60,
};

export const SOURCE_PERMISSION_STATUSES = [
  'approved',
  'candidate_only',
  'restricted',
  'disabled',
] as const;
export type SourcePermissionStatus = (typeof SOURCE_PERMISSION_STATUSES)[number];

export const DISCOVERY_METHODS = [
  'rss',
  'sitemap',
  'json_ld',
  'html',
  'playwright_whitelisted',
  'submission',
] as const;
export type DiscoveryMethod = (typeof DISCOVERY_METHODS)[number];
