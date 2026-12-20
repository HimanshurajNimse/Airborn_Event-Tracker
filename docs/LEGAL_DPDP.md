# Legal, Privacy & DPDP Act 2023 Compliance Guide

> [!IMPORTANT]
> **Pre-Deployment Gate (PRD Section 16)**: Before any commercial or external production launch, a qualified Indian legal professional must review the live source permission records, privacy notice, and DPDP data-handling procedures.

## 1. India Digital Personal Data Protection (DPDP) Act 2023 Alignment

Organizer email addresses and phone numbers may constitute personal data under the DPDP Act 2023 when linked to identifiable individuals. Airborn Event Intelligence enforces the following technical controls:

1. **Business Contact Scope Only**:
   - The crawler and organizer submit form collect **only public business/sponsorship contact channels** (`sponsorship@...`, `info@...`, official race director business inquiry numbers published on permitted organizer pages, or self-submitted via `/submit` with explicit consent).
   - Never collect private personal social media profiles, private DMs, login-gated directories, or participant lists.
2. **Source Attribution & Purpose Limitation**:
   - Every contact field in `organizers` stores `phone_source_url` / provenance and `phone_permitted_whatsapp` boolean.
   - Contact details are used strictly for evaluating and initiating B2B sports event sponsorship inquiries by authorised Airborn staff.
3. **Storage & Retention Limits**:
   - Organizer contact records include `retention_expires_at` (default: **365 days** from last verified active event or outreach interaction, automatically surfaced for purge/re-verification).
   - Database exports (`weekly-export.yml`) are encrypted/stored privately as ephemeral workflow artifacts and excluded via `.gitignore` so personal data is **never committed to Git**.
4. **Correction & Erasure Workflow**:
   - Public route `/legal` documents the Privacy Policy, Terms of Use, and Data Principal Grievance / Correction / Deletion process.
   - Admins can execute one-click **DPDP Contact Redaction / Erasure** (`DELETE /api/v1/organizers/:id/personal-data` / Admin action), which nulls personal contact fields, revokes WhatsApp click-to-chat availability, and records an immutable entry in `audit_logs`.

## 2. Intellectual Property & Web Scraping Controls

- **Facts, Not Full Copy**: We store factual metadata (event name, city, venue, dates, URLs) and brief evidence snippets (`<= 500` chars) with direct `source_url` links—never full copyrighted articles or raw HTML mirrors.
- **No Keyword Fabrication**: Sponsorship availability is categorized strictly into `confirmed_availability`, `potential_opportunity`, `historical_sponsorship_evidence`, or `no_information`. Competitor intelligence records only publicly documented past sponsors.
