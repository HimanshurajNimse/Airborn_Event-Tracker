import { Link } from 'react-router-dom';
import { StatusPill } from '../components/Badges';
import { ThemeToggleButton } from '../lib/theme';

export function PhaseModulePreviewPage({
  eyebrow = 'WORKSPACE  /  MODULE',
  title,
  subtitle,
  phase,
  summary,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  phase: string;
  summary: string;
}) {
  return (
    <div className="space-y-[20px]">
      <div className="space-y-[4px]">
        <p className="text-[10px] font-semibold leading-[14px] tracking-[1.7px] text-[var(--ab-ink-muted)] uppercase">
          {eyebrow}
        </p>
        <h1 className="font-display text-[36px] sm:text-[42px] font-bold leading-[1.2] tracking-[-0.84px] text-[var(--ab-ink)]">
          {title}
        </h1>
        {subtitle && <p className="text-[14px] leading-[20px] text-[var(--ab-ink-muted)]">{subtitle}</p>}
      </div>

      <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[8px] p-6 space-y-3 max-w-3xl">
        <StatusPill label={phase} tone="review" />
        <p className="text-[14px] text-[var(--ab-ink)] leading-[21px]">{summary}</p>
        <p className="text-[12px] text-[var(--ab-ink-muted)]">
          All 26 D1 relational tables, indexes, and zero-cost quota guardrails are already migrated and ready for this
          module once you give the go-ahead for Phase 3+.
        </p>
      </div>
    </div>
  );
}

export function LegalDpdpPage() {
  return (
    <div className="min-h-screen bg-[var(--ab-canvas)] text-[var(--ab-ink)] px-4 py-12">
      <div className="max-w-3xl mx-auto bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[10px] p-8 space-y-5">
        <div className="flex items-center justify-between gap-4 border-b border-[var(--ab-border)] pb-4">
          <div>
            <p className="text-[10px] font-semibold tracking-[1.7px] text-[var(--ab-ink-muted)] uppercase">
              AIRBORN EVENT INTELLIGENCE / LEGAL
            </p>
            <h1 className="font-display text-[26px] font-bold text-[var(--ab-ink)]">
              Privacy Policy, Terms & DPDP Act 2023 Compliance
            </h1>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <ThemeToggleButton />
            <Link
              to="/"
              className="rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-3.5 py-2 text-[12px] font-semibold text-[var(--ab-ink)] hover:bg-[var(--ab-surface-subtle)]"
            >
              ← Back to workspace
            </Link>
          </div>
        </div>

        <p className="text-[14px] leading-[21px] text-[var(--ab-ink-muted)]">
          AIRBORN Event Intelligence indexes publicly published sporting and fitness event metadata across Nashik,
          Mumbai and Pune solely to evaluate partnership and sponsorship opportunities.
        </p>

        <ul className="list-disc pl-5 space-y-2.5 text-[13px] leading-[20px] text-[var(--ab-ink)]">
          <li>
            <strong>Business Contacts Only (DPDP Act 2023):</strong> Only public business sponsorship emails and phone
            numbers published on permitted organizer pages or self-submitted via our Organizer Submit Form are stored,
            with full source URL attribution and a 365-day retention review window.
          </li>
          <li>
            <strong>Correction & Erasure Requests:</strong> Event organizers may request immediate correction or
            deletion of their business contact details at any time; Admins execute redaction with an immutable D1 audit
            log entry.
          </li>
          <li>
            <strong>Respect for Platform Terms:</strong> robots.txt directives are honoured on every crawl; no
            login-gated social profiles, private messages, or CAPTCHAs are ever accessed or bypassed.
          </li>
        </ul>
      </div>
    </div>
  );
}
