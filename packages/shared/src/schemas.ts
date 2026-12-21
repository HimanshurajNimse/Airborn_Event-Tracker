import { z } from 'zod';
import {
  DISCOVERY_METHODS,
  EVIDENCE_CLASSES,
  OPPORTUNITY_TYPES,
  OUTREACH_CHANNELS,
  PIPELINE_STAGES,
  PITCH_TEMPLATES,
  SOURCE_PERMISSION_STATUSES,
  USER_ROLES,
} from './constants';

export const SafeHttpsUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine((val) => {
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '0.0.0.0' ||
        host === '::1' ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
        /^169\.254\./.test(host)
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }, 'Must be a public HTTPS URL (SSRF protection)');

export const IngestOpportunitySchema = z.object({
  opportunity_type: z.enum(OPPORTUNITY_TYPES),
  evidence_class: z.enum(EVIDENCE_CLASSES),
  evidence_text: z.string().min(1).max(1000),
  source_url: SafeHttpsUrlSchema,
  historical_sponsors: z.array(z.string().max(120)).max(25).default([]),
  confidence: z.number().min(0).max(100),
});

export const IngestOrganizerSchema = z.object({
  name: z.string().min(2).max(200),
  normalized_name: z.string().min(2).max(200),
  website_url: SafeHttpsUrlSchema.nullable().optional(),
  public_business_email: z.string().email().max(254).nullable().optional(),
  public_business_phone: z.string().max(32).nullable().optional(),
  phone_source_url: SafeHttpsUrlSchema.nullable().optional(),
  phone_permitted_whatsapp: z.boolean().default(false),
  city: z.string().max(80).nullable().optional(),
  credibility_score: z.number().min(0).max(100).nullable().optional(),
});

export const IngestAdditionalSourceSchema = z.object({
  source_registry_id: z.string().min(2).max(100),
  source_url: SafeHttpsUrlSchema,
  retrieval_method: z.enum(DISCOVERY_METHODS),
  content_hash: z.string().min(8).max(128),
  etag: z.string().max(256).nullable().optional(),
  last_modified: z.string().max(256).nullable().optional(),
  field_provenance: z.record(z.string(), z.string()).default({}),
});

export const IngestEventItemSchema = z.object({
  external_key: z.string().min(3).max(256),
  source_registry_id: z.string().min(2).max(100),
  source_priority_tier: z.enum(['high', 'low']).default('high'),
  source_url: SafeHttpsUrlSchema,
  retrieval_method: z.enum(DISCOVERY_METHODS),
  content_hash: z.string().min(8).max(128),
  etag: z.string().max(256).nullable().optional(),
  last_modified: z.string().max(256).nullable().optional(),
  title: z.string().min(3).max(240),
  normalized_stem: z.string().min(2).max(200),
  description_extract: z.string().max(2000).nullable().optional(),
  city: z.string().min(2).max(80),
  venue_name: z.string().max(200).nullable().optional(),
  address: z.string().max(300).nullable().optional(),
  start_at_utc: z.string().datetime().nullable().optional(),
  end_at_utc: z.string().datetime().nullable().optional(),
  registration_opens_at_utc: z.string().datetime().nullable().optional(),
  registration_deadline_utc: z.string().datetime().nullable().optional(),
  status: z.enum(['confirmed', 'forecast_inferred', 'cancelled', 'completed']).default('confirmed'),
  verification_status: z
    .enum(['unverified', 'verified', 'needs_verification', 'organizer_submitted'])
    .optional(),
  is_conflicting: z.boolean().default(false),
  conflict_fields: z.record(z.string(), z.array(z.string())).optional(),
  primary_url: SafeHttpsUrlSchema,
  registration_url: SafeHttpsUrlSchema.nullable().optional(),
  categories: z
    .array(
      z.object({
        category: z.string().min(2).max(80),
        is_primary: z.boolean().default(false),
        confidence: z.number().min(0).max(100).default(80),
      }),
    )
    .min(1)
    .max(5),
  field_provenance: z.record(z.string(), z.string()).default({}),
  organizer: IngestOrganizerSchema.nullable().optional(),
  opportunities: z.array(IngestOpportunitySchema).max(12).default([]),
  duplicate_count: z.number().int().min(1).max(50).default(1),
  match_confidence: z.number().min(0).max(100).default(100),
  additional_sources: z.array(IngestAdditionalSourceSchema).max(20).default([]),
});

export const IngestBatchPayloadSchema = z.object({
  idempotency_key: z.string().min(8).max(128),
  run_type: z
    .enum(['crawl_daily', 'refresh_48h', 'deadline_check', 'sponsorship_weekly', 'verify_only', 'manual'])
    .default('crawl_daily'),
  crawler_version: z.string().max(40).default('1.1.0'),
  sent_at_utc: z.string().datetime(),
  duplicate_rate: z.number().min(0).max(1).default(0),
  source_errors: z
    .array(
      z.object({
        source_registry_id: z.string().max(100),
        error_message: z.string().max(500),
      }),
    )
    .max(50)
    .default([]),
  events: z.array(IngestEventItemSchema).max(100),
});

export type IngestBatchPayload = z.infer<typeof IngestBatchPayloadSchema>;
export type IngestEventItem = z.infer<typeof IngestEventItemSchema>;

export const DevLoginRequestSchema = z.object({
  email: z.string().email().max(254),
});

export const OAuthLoginRequestSchema = z.object({
  provider: z.enum(['google', 'github']),
  code: z.string().min(4).max(2048),
  redirect_uri: z.string().url().max(512),
});

export const FeedbackRequestSchema = z.object({
  signal: z.enum(['interested', 'not_relevant', 'high_priority', 'already_known', 'bad_data']),
  reason: z.string().max(400).optional(),
});

export const PipelinePatchSchema = z.object({
  stage: z.enum(PIPELINE_STAGES).optional(),
  owner_user_id: z.string().max(80).nullable().optional(),
  next_action: z.string().max(300).nullable().optional(),
  next_action_due_utc: z.string().datetime().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

export const SourceRegistryPatchSchema = z.object({
  permission_status: z.enum(SOURCE_PERMISSION_STATUSES).optional(),
  is_enabled: z.boolean().optional(),
  priority_tier: z.enum(['high', 'low']).optional(),
  crawl_interval_hours: z.number().int().min(1).max(720).optional(),
  tos_audit_result: z.string().max(500).optional(),
  robots_audit_result: z.string().max(500).optional(),
});

export const UserRolePatchSchema = z.object({
  role: z.enum(USER_ROLES).optional(),
  is_allowlisted: z.boolean().optional(),
});

export const CreateAllowlistUserSchema = z.object({
  email: z.string().email().max(254),
  name: z.string().min(1).max(120),
  role: z.enum(USER_ROLES),
});

export const CreateSourceRegistrySchema = z.object({
  id: z
    .string()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9_]+$/, 'Source ID must use lowercase letters, digits, and underscores'),
  name: z.string().min(3).max(160),
  base_url: SafeHttpsUrlSchema,
  url_pattern: z.string().min(8).max(300),
  cities: z.array(z.string().min(2).max(60)).min(1).max(10),
  discovery_method: z.enum(DISCOVERY_METHODS),
  tos_audit_result: z.string().min(5).max(500),
  robots_audit_result: z.string().min(3).max(500),
  permission_status: z.enum(SOURCE_PERMISSION_STATUSES),
  is_enabled: z.boolean().default(false),
  priority_tier: z.enum(['high', 'low']).default('high'),
  crawl_interval_hours: z.number().int().min(1).max(720).default(24),
  rate_limit_seconds: z.number().int().min(2).max(60).default(3),
});

export const ManualUrlDiscoverySchema = z.object({
  url: SafeHttpsUrlSchema,
  title_hint: z.string().min(3).max(200),
  city: z.string().min(2).max(80),
  category: z.string().min(2).max(80).default('Running'),
  notes: z.string().max(500).optional(),
});

export const ScoringWeightsSchema = z.object({
  version: z.string().min(1).max(32).default('v1.1.0'),
  overallBlend: z
    .object({
      relevance: z.number().min(0.1).max(0.9),
      sponsorship: z.number().min(0.1).max(0.9),
    })
    .refine(
      (b) => Math.abs(b.relevance + b.sponsorship - 1) < 0.001,
      'Overall blend weights (relevance + sponsorship) must sum to 1.0',
    ),
  relevance: z
    .object({
      plannerInterest: z.number().min(0).max(100),
      brandFit: z.number().min(0).max(100),
      audienceRelevance: z.number().min(0).max(100),
      location: z.number().min(0).max(100),
      organizerCredibility: z.number().min(0).max(100),
    })
    .refine(
      (r) =>
        Math.abs(
          r.plannerInterest + r.brandFit + r.audienceRelevance + r.location + r.organizerCredibility - 100,
        ) < 0.01,
      'Relevance component weights must sum to 100',
    ),
  sponsorship: z
    .object({
      evidenceStrength: z.number().min(0).max(100),
      opportunityTypeFit: z.number().min(0).max(100),
      contactability: z.number().min(0).max(100),
      timingLeadTime: z.number().min(0).max(100),
    })
    .refine(
      (s) =>
        Math.abs(s.evidenceStrength + s.opportunityTypeFit + s.contactability + s.timingLeadTime - 100) < 0.01,
      'Sponsorship component weights must sum to 100',
    ),
  shrinkageK: z.number().min(1).max(50).default(5),
  lowConfidenceThreshold: z.number().min(20).max(90).default(60),
});

export const SponsorshipVerifyPatchSchema = z.object({
  verification_status: z.enum(['verified', 'rejected', 'unverified']),
  evidence_class: z.enum(EVIDENCE_CLASSES).optional(),
});

export const OnboardingSeedSchema = z.object({
  completed: z.boolean().default(true),
  seeded_cities: z.array(z.string().min(2).max(60)).min(1).max(20),
  seeded_categories: z.array(z.string().min(2).max(60)).min(1).max(20),
  priority_opportunity_types: z.array(z.enum(OPPORTUNITY_TYPES)).min(1).max(12).optional(),
});

export const DpdpRedactionSchema = z.object({
  reason: z.string().min(3).max(300).default('DPDP Act 2023 personal-data redaction request'),
});

// --- PHASE 4: PIPELINE, OUTREACH, PITCH DRAFTS, PUBLIC SUBMIT, TELEGRAM & .ICS ---

export const CreatePipelineItemSchema = z.object({
  event_id: z.string().min(3).max(80),
  opportunity_id: z.string().max(80).nullable().optional(),
  stage: z.enum(PIPELINE_STAGES).default('identified'),
  owner_user_id: z.string().max(80).nullable().optional(),
  next_action: z.string().max(300).nullable().optional(),
  next_action_due_utc: z.string().datetime().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

export const CreateOutreachRecordSchema = z.object({
  event_id: z.string().min(3).max(80),
  organizer_id: z.string().max(80).nullable().optional(),
  pipeline_item_id: z.string().max(80).nullable().optional(),
  channel: z.enum(OUTREACH_CHANNELS),
  summary: z.string().min(3).max(1500),
  contacted_at: z.string().datetime().optional(),
  response_status: z
    .enum(['awaiting_reply', 'replied_positive', 'replied_neutral', 'declined', 'follow_up_needed'])
    .default('awaiting_reply'),
});

export const CreatePitchDraftSchema = z.object({
  event_id: z.string().min(3).max(80),
  organizer_id: z.string().max(80).nullable().optional(),
  pipeline_item_id: z.string().max(80).nullable().optional(),
  template_key: z.enum(PITCH_TEMPLATES).default('apparel_partner_intro'),
  offer_summary: z.string().min(5).max(800),
  use_ai_polish: z.boolean().default(false),
});

export const PatchPitchDraftSchema = z.object({
  generated_body: z.string().min(10).max(5000).optional(),
  review_status: z.enum(['draft', 'reviewed', 'used']).optional(),
});

export const PublicSubmissionSchema = z.object({
  event_title: z.string().min(4).max(200),
  city: z.string().min(2).max(80),
  venue_name: z.string().max(200).nullable().optional(),
  start_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format when a confirmed date is known')
    .nullable()
    .optional()
    .or(z.literal('')),
  end_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format')
    .nullable()
    .optional()
    .or(z.literal('')),
  category: z.string().min(2).max(80),
  organizer_name: z.string().min(2).max(160),
  business_email: z.string().email().max(254),
  business_phone: z.string().max(40).nullable().optional(),
  website_url: SafeHttpsUrlSchema.nullable().optional().or(z.literal('')),
  sponsorship_package_details: z.string().max(2000).nullable().optional(),
  consent_dpdp: z.literal(true, {
    errorMap: () => ({ message: 'Explicit DPDP Act 2023 business-contact consent is required' }),
  }),
  website_hp: z.string().max(200).optional(), // Hidden honeypot field (must remain empty for humans)
  turnstile_token: z.string().max(2048).optional(),
});

export const ModerateSubmissionSchema = z.object({
  action: z.enum(['approve', 'reject', 'spam']),
  review_notes: z.string().max(800).optional(),
});

export const TelegramAlertPrefsSchema = z.object({
  p1_events: z.boolean().default(true),
  deadlines: z.boolean().default(true),
  overdue_pipeline: z.boolean().default(true),
  forecasts: z.boolean().default(true),
  weekly_digest: z.boolean().default(true),
  system_health: z.boolean().default(true),
});

export const CalendarTokenCreateSchema = z.object({
  filter_prefs: z
    .object({
      interested: z.boolean().default(true),
      deadlines: z.boolean().default(true),
      pipeline_actions: z.boolean().default(true),
    })
    .default({ interested: true, deadlines: true, pipeline_actions: true }),
});

// --- PHASE 5: TIERED CITED RESEARCH ASSISTANT ---

export const AssistantQuerySchema = z.object({
  question: z.string().trim().min(3, 'Ask a question of at least 3 characters').max(600),
  city: z.string().max(80).optional(),
  category: z.string().max(80).optional(),
  include_completed: z.boolean().default(false),
  include_forecasts: z.boolean().default(true),
  max_results: z.number().int().min(1).max(12).default(6),
});

export type AssistantQueryInput = z.infer<typeof AssistantQuerySchema>;
