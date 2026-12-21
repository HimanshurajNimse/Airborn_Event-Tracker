import { DEFAULT_CATEGORIES, DEFAULT_CITIES } from '@airborn/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ThemeToggleButton } from '../lib/theme';

export function PublicSubmitPage() {
  const [eventTitle, setEventTitle] = useState('');
  const [city, setCity] = useState<string>(DEFAULT_CITIES[0]);
  const [venueName, setVenueName] = useState('');
  const [startDate, setStartDate] = useState('');
  const [category, setCategory] = useState<string>(DEFAULT_CATEGORIES[0]);
  const [organizerName, setOrganizerName] = useState('');
  const [businessEmail, setBusinessEmail] = useState('');
  const [businessPhone, setBusinessPhone] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [sponsorshipDetails, setSponsorshipDetails] = useState('');
  const [consentDpdp, setConsentDpdp] = useState(false);
  const [websiteHp, setWebsiteHp] = useState(''); // Honeypot — hidden from humans

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedId, setSubmittedId] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_title: eventTitle,
          city,
          venue_name: venueName || null,
          start_date: startDate || null,
          category,
          organizer_name: organizerName,
          business_email: businessEmail,
          business_phone: businessPhone || null,
          website_url: websiteUrl || null,
          sponsorship_package_details: sponsorshipDetails || null,
          consent_dpdp: consentDpdp,
          website_hp: websiteHp,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        submission_id?: string;
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(json?.error?.message || `Submission failed (${res.status})`);
      }
      setSubmittedId(json.submission_id ?? 'received');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit event');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--ab-canvas)] text-[var(--ab-ink)] py-10 px-4">
      <div className="max-w-[680px] mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <Link to="/" className="flex items-center gap-3">
            <div className="bg-[#252923] rounded-[6px] px-2.5 py-1.5">
              <img src="/assets/airborn-logo.png" alt="AIRBORN" width={54} height={30} className="h-[26px] w-auto" />
            </div>
            <div>
              <p className="text-[10px] font-semibold tracking-[1.8px] text-[var(--ab-accent-text)] uppercase">
                PUBLIC ORGANIZER PORTAL
              </p>
              <p className="text-[13px] font-semibold text-[var(--ab-ink)]">AIRBORN Event Intelligence</p>
            </div>
          </Link>
          <ThemeToggleButton />
        </div>

        <div className="bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[6px] p-6 sm:p-8 space-y-5">
          <div className="space-y-1.5">
            <h1 className="font-['Manrope',sans-serif] text-[26px] font-semibold text-[var(--ab-ink)]">
              Submit an outdoor sports or fitness event
            </h1>
            <p className="text-[13px] text-[var(--ab-ink-secondary)]">
              Share confirmed Maharashtra event details and sponsorship opportunities with the AIRBORN partnerships team. All submissions are reviewed by our planners before publishing.
            </p>
          </div>

          {submittedId ? (
            <div className="bg-[var(--ab-pill-olive-bg)] border border-[var(--ab-border)] rounded-[5px] p-5 space-y-2">
              <p className="text-[14px] font-semibold text-[var(--ab-pill-olive-text)]">
                Submission received for planner moderation ✓
              </p>
              <p className="text-[12px] text-[var(--ab-ink-secondary)]">
                Reference ID: <strong>{submittedId}</strong>. Our partnerships team will verify your official event details and reach out via your business contact if there is a fit.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSubmittedId(null);
                  setEventTitle('');
                  setSponsorshipDetails('');
                }}
                className="mt-2 px-3 py-1.5 rounded-[5px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] text-[12px] font-semibold cursor-pointer"
              >
                Submit another event
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div className="bg-red-500/10 border border-red-500/30 rounded-[5px] px-3.5 py-2.5 text-[12px] text-red-700 dark:text-red-300">
                  {error}
                </div>
              )}

              {/* Hidden Honeypot Trap */}
              <div className="hidden" aria-hidden="true">
                <label>
                  Leave blank
                  <input tabIndex={-1} autoComplete="off" value={websiteHp} onChange={(e) => setWebsiteHp(e.target.value)} />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">Event title *</label>
                  <input
                    required
                    minLength={4}
                    value={eventTitle}
                    onChange={(e) => setEventTitle(e.target.value)}
                    placeholder="e.g., Sahyadri Monsoon Trail 25K 2027"
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">City *</label>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  >
                    {DEFAULT_CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">Sport / category *</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  >
                    {DEFAULT_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">
                    Confirmed date (leave blank if TBC)
                  </label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">Venue / trailhead</label>
                  <input
                    value={venueName}
                    onChange={(e) => setVenueName(e.target.value)}
                    placeholder="e.g., Gangapur Backwaters, Nashik"
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">Organizer / club name *</label>
                  <input
                    required
                    value={organizerName}
                    onChange={(e) => setOrganizerName(e.target.value)}
                    placeholder="Official organization or race club"
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">Official business email *</label>
                  <input
                    required
                    type="email"
                    value={businessEmail}
                    onChange={(e) => setBusinessEmail(e.target.value)}
                    placeholder="partnerships@yourrace.org"
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">Business phone (optional)</label>
                  <input
                    value={businessPhone}
                    onChange={(e) => setBusinessPhone(e.target.value)}
                    placeholder="+91 98XXXXXXXX"
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">Official HTTPS website</label>
                  <input
                    type="url"
                    value={websiteUrl}
                    onChange={(e) => setWebsiteUrl(e.target.value)}
                    placeholder="https://yourrace.org"
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[12px] font-semibold text-[var(--ab-ink)] mb-1">
                    Sponsorship & apparel partnership details
                  </label>
                  <textarea
                    rows={3}
                    value={sponsorshipDetails}
                    onChange={(e) => setSponsorshipDetails(e.target.value)}
                    placeholder="Describe open partner tiers (e.g., Official Apparel Partner, Finisher Tees, Expo Stall, Sampling)..."
                    className="w-full px-3 py-2 text-[13px] rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border-control)] text-[var(--ab-ink)]"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-[5px] bg-[var(--ab-surface-subtle)] border border-[var(--ab-border)] text-[12px] text-[var(--ab-ink-secondary)] cursor-pointer">
                <input
                  required
                  type="checkbox"
                  checked={consentDpdp}
                  onChange={(e) => setConsentDpdp(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I confirm these are official business event details and consent under India&apos;s{' '}
                  <Link to="/legal" className="text-[var(--ab-accent-text)] underline">
                    DPDP Act 2023 notice
                  </Link>{' '}
                  for AIRBORN to store this business contact for sponsorship evaluation (erasable on request).
                </span>
              </label>

              <button
                type="submit"
                disabled={submitting || !consentDpdp}
                className="w-full py-2.5 rounded-[5px] bg-[var(--ab-btn-primary-bg)] text-[var(--ab-btn-primary-text)] text-[13px] font-semibold hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
              >
                {submitting ? 'Submitting for moderation…' : 'Submit event for moderation'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
